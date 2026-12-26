"""微信聊天清单的只读枚举（自动发现用）。

数据来源全部走已验证的只读快照连接（WeChatSnapshots），不额外依赖 SDK：
  * session.db 的 SessionTable：当前可见会话（is_hidden=0），带未读与最近一句摘要；
  * contact.db 的 contact：显示名（备注优先），chat_room 用来标记群。

只返回「聊天身份」——显示名、类型、chatId。不读正文、不读摘要，避免把私聊内容
带到宿主侧。发现是幂等的：同一批聊天重复上报不会产生副作用。
"""
import json
import os
import sqlite3

# 系统号/公众号不是「能对话的聊天」：给它们建会话只会把侧栏塞满噪音。
SYSTEM_ACCOUNTS = frozenset({
    "filehelper", "weixin", "fmessage", "medianote", "qqmail", "tmessage",
    "qmessage", "floatbottle", "newsapp", "notifymessage", "weibo",
    # 微信自带的品牌会话占位，不是真人聊天（实测这台机器上会出现）。
    "brandservicesessionholder",
})
SYSTEM_SUFFIXES = ("@openim",)


def is_group(chat_id):
    return chat_id.endswith("@chatroom")


def is_system(chat_id):
    return chat_id in SYSTEM_ACCOUNTS or chat_id.startswith("gh_") or chat_id.endswith(SYSTEM_SUFFIXES)


def _contact_names(contacts):
    """username → 显示名。备注优先，其次昵称；都没有就用 wxid 本身。"""
    names = {}
    for row in contacts.execute("SELECT username,nick_name,remark FROM contact"):
        username, nick, remark = row[0], row[1], row[2]
        if not isinstance(username, str) or not username:
            continue
        for candidate in (remark, nick):
            if isinstance(candidate, str) and candidate.strip():
                names[username] = candidate.strip()
                break
        else:
            names.setdefault(username, username)
    return names


def _clean_name(value):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:40]


def _read_varint(buf, idx):
    val, shift = 0, 0
    end = len(buf)
    while idx < end:
        byte = buf[idx]
        idx += 1
        val |= (byte & 0x7F) << shift
        if not (byte & 0x80):
            return val, idx
        shift += 7
        if shift > 63:
            raise ValueError("varint overflow")
    raise ValueError("unexpected eof")


def _iter_pb_fields(buf):
    idx = 0
    end = len(buf)
    while idx < end:
        tag, idx = _read_varint(buf, idx)
        field_no, wire_type = tag >> 3, tag & 7
        if wire_type == 0:
            val, idx = _read_varint(buf, idx)
            yield field_no, wire_type, val
        elif wire_type == 1:
            if idx + 8 > end:
                raise ValueError("truncated fixed64")
            yield field_no, wire_type, buf[idx:idx + 8]
            idx += 8
        elif wire_type == 2:
            length, idx = _read_varint(buf, idx)
            if length < 0 or idx + length > end:
                raise ValueError("truncated bytes")
            yield field_no, wire_type, buf[idx:idx + length]
            idx += length
        elif wire_type == 5:
            if idx + 4 > end:
                raise ValueError("truncated fixed32")
            yield field_no, wire_type, buf[idx:idx + 4]
            idx += 4
        else:
            raise ValueError("unsupported wire type")


def _parse_room_display_names(ext_buffer):
    """从微信 4.x chat_room.ext_buffer（protobuf）安全提取群内昵称 {username: display_name}。"""
    if not isinstance(ext_buffer, (bytes, bytearray, memoryview)) or not ext_buffer:
        return {}
    raw = bytes(ext_buffer)
    result = {}
    try:
        for field_no, wire_type, val in _iter_pb_fields(raw):
            if field_no != 1 or wire_type != 2:
                continue
            username = ""
            display = ""
            for sub_no, sub_wire, sub_val in _iter_pb_fields(val):
                if sub_wire != 2:
                    continue
                if sub_no == 1:
                    username = sub_val.decode("utf-8", errors="ignore").strip()
                elif sub_no == 2:
                    display = _clean_name(sub_val.decode("utf-8", errors="ignore"))
            if username and display:
                result[username] = display
    except Exception:
        return {}
    return result


def _group_members(
    contacts,
    group_ids,
    names,
    *,
    max_per_group=500,
    max_total=2000,
    max_bytes=360000,
):
    """按活跃群顺序收集群成员展示名（群昵称 > 备注 > 微信昵称，未知留空串以保留人数计数）。"""
    if not group_ids:
        return {}
    try:
        room_rows = contacts.execute(
            "SELECT r.id, r.username, r.ext_buffer FROM chat_room r "
            "WHERE r.username IN (SELECT value FROM json_each(?))",
            (json.dumps(group_ids, ensure_ascii=False),),
        ).fetchall()
    except sqlite3.OperationalError:
        return {}
    if not room_rows:
        return {}

    room_info = {}
    room_by_group = {}
    for room_id, room_username, ext_buffer in room_rows:
        if not isinstance(room_username, str) or not room_username:
            continue
        parsed = _parse_room_display_names(ext_buffer)
        room_info[room_id] = (room_username, parsed)
        room_by_group[room_username] = parsed
    if not room_info:
        return {}

    try:
        member_rows = contacts.execute(
            "SELECT m.room_id, c.username, c.nick_name, c.remark "
            "FROM chatroom_member m JOIN contact c ON c.id=m.member_id "
            "WHERE m.room_id IN (SELECT value FROM json_each(?))",
            (json.dumps(list(room_info), ensure_ascii=False),),
        ).fetchall()
    except sqlite3.OperationalError:
        return {}

    rows_by_group = {}
    for room_id, username, nick, remark in member_rows:
        info = room_info.get(room_id)
        if not info or not isinstance(username, str) or not username:
            continue
        group_id, _ = info
        rows_by_group.setdefault(group_id, []).append((username, nick, remark))

    members_by_group = {}
    total = 0
    used_bytes = 2
    seen_groups = set()
    budget_exhausted = False
    for group_id in group_ids:
        if group_id in seen_groups:
            continue
        seen_groups.add(group_id)
        if budget_exhausted or total >= max_total or used_bytes >= max_bytes:
            break
        raw_rows = rows_by_group.get(group_id)
        room_names = room_by_group.get(group_id)
        if not raw_rows or room_names is None:
            continue
        deduped = {}
        for username, nick, remark in raw_rows:
            contact_name = names.get(username)
            if contact_name == username:
                contact_name = ""
            resolved = (
                room_names.get(username)
                or _clean_name(remark)
                or _clean_name(nick)
                or _clean_name(contact_name)
                or ""
            )
            prev = deduped.get(username)
            if prev is None or (not prev and resolved):
                deduped[username] = resolved
        group_overhead = len(json.dumps(group_id, ensure_ascii=False).encode("utf-8")) + 6
        if used_bytes + group_overhead > max_bytes:
            break
        bucket = {}
        group_bytes = group_overhead
        for username in sorted(deduped):
            if len(bucket) >= max_per_group or total >= max_total:
                break
            resolved = deduped[username]
            entry_bytes = (
                len(json.dumps(username, ensure_ascii=False).encode("utf-8"))
                + len(json.dumps(resolved, ensure_ascii=False).encode("utf-8"))
                + 4
            )
            if used_bytes + group_bytes + entry_bytes > max_bytes:
                budget_exhausted = True
                break
            bucket[username] = resolved
            group_bytes += entry_bytes
            total += 1
        if bucket:
            members_by_group[group_id] = bucket
            used_bytes += group_bytes
    return members_by_group


def discover_chats(source, limit=500, *, wizard=False):
    """枚举这台账号上「能对话的聊天」。

    返回 [{'chatId','chatType','displayName','members'?}]，按「群在前、私聊在后，名字排序」，
    保证同一批上报的顺序稳定（宿主据此决定建会话顺序，顺序不稳定会闪）。
    """
    with source.open_sessions() as sessions:
        rows = sessions.execute(
            "SELECT username,sort_timestamp FROM SessionTable WHERE is_hidden=0 ORDER BY sort_timestamp DESC LIMIT ?",
            (limit,)
        ).fetchall()
    chat_ids = []
    times = {}
    for row in rows:
        chat_id = row[0]
        if not isinstance(chat_id, str) or not chat_id or chat_id in times:
            continue
        # 自己的账号不是聊天；系统号与公众号不建会话。
        if chat_id == source.account_id or is_system(chat_id):
            continue
        times[chat_id] = row[1]
        chat_ids.append(chat_id)

    group_ids = [chat_id for chat_id in chat_ids if is_group(chat_id)]
    with source.open_contacts() as contacts:
        names = _contact_names(contacts)
        if wizard:
            # 向导只需要总数，不加载成员身份，也不受上报成员数预算影响。
            counts = {}
            if group_ids:
                try:
                    counts = dict(contacts.execute(
                        "SELECT r.username, count(m.member_id) FROM chat_room r "
                        "JOIN chatroom_member m ON m.room_id=r.id "
                        "WHERE r.username IN (SELECT value FROM json_each(?)) GROUP BY r.username",
                        (json.dumps(group_ids),)))
                except sqlite3.OperationalError:
                    pass  # 部分版本没有成员表。
            return dict(
                privateChats=[dict(chatId=c, name=names.get(c) or c, lastTime=times[c])
                              for c in chat_ids if not is_group(c)],
                groups=[dict(chatId=c, name=names.get(c) or c, memberCount=counts.get(c, 0))
                        for c in group_ids])
        members_by_group = _group_members(contacts, group_ids, names)
    chats = []
    for chat_id in chat_ids:
        chat_type = "group" if is_group(chat_id) else "private"
        display = names.get(chat_id) or chat_id
        entry = {
            "chatId": chat_id,
            "chatType": chat_type,
            # 群没有备注概念，contact 里就是群名；私聊取备注/昵称。
            "displayName": display[:64] if isinstance(display, str) else chat_id,
        }
        if chat_type == "group" and members_by_group.get(chat_id):
            entry["members"] = members_by_group[chat_id]
        chats.append(entry)
    chats.sort(key=lambda item: (0 if item["chatType"] == "group" else 1, item["displayName"] or item["chatId"]))
    return chats


def discover_media_present(source):
    """可选的诊断位：这里只判断 session 库能不能打开，不抛给主循环。"""
    try:
        with source.open_sessions() as sessions:
            sessions.execute("SELECT 1 FROM SessionTable LIMIT 1").fetchall()
        return True
    except Exception:
        return False


def shard_names(source):
    """消息分片名（诊断用；poll 自己会再取一次，这里只给面板看数量）。"""
    return [os.path.basename(name) for name in source.shards()]
