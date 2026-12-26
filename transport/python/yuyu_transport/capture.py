"""消费已验证完整的数据库页。字段遵循本机 wechatauto-replica 1.2.7.0。

不在此启动现役 Listener：它会在回调失败耗尽后推进自己的水位。
上游还必须证明分片查询完整、分页边界完整，才能设置 complete=True。
"""
import hashlib
import re
from pathlib import Path

from .chatset import ChatSet
from .media import MEDIA_TYPES, media_metadata
from .spool import encoded, required, integer

PLACEHOLDERS = {"image": "[图片]", "sticker": "[表情]"}

def source_event_id(account, generation, chat, shard, local_id):
    return "wxdb:" + hashlib.sha256(encoded([account, generation, chat, shard, local_id]).encode()).hexdigest()


class TextCapture:
    def __init__(self, spool, self_id, allowed_chats, test_group=None, media=None):
        self.spool = spool
        self.self_id = required(self_id, "self_id")
        # allowed_chats 是 ChatSet（运行期可扩充）。老调用方传 list 时由 ChatSet 包一层，
        # 语义不变：不在集合里的聊天仍然拒绝提交。自动发现会往同一个实例里 add 新聊天。
        self.allowed_chats = allowed_chats if hasattr(allowed_chats, "add") else ChatSet(required(c, "chatId") for c in allowed_chats)
        self.test_group = test_group
        # media 是 ImageFetcher；为 None 时只把类型标出来，不落盘、不阻塞。
        self.media = media

    @staticmethod
    def is_recall(*bodies):
        # Only call for system rows. User text can quote the very same XML.
        for body in bodies:
            if isinstance(body, bytes):
                body = body.decode("utf-8", errors="replace")
            if isinstance(body, str) and re.search(r'(?i)<revokemsg\b|type\s*=\s*["\']revokemsg["\']|撤回了一条消息', body):
                return True
        return False

    def commit_page(self, chat_id, rows, *, expected_cursor, through_seq, complete, position_field="sort_seq", stream=None,
                    filtered=False):
        if chat_id not in self.allowed_chats:
            raise ValueError("chat not allowed")
        if complete is not True:
            raise ValueError("incomplete source page must not advance watermark")
        if position_field not in ("sort_seq", "local_id"):
            raise ValueError("invalid source position field")
        integer(through_seq, "through_seq")
        if not filtered and not rows and through_seq != expected_cursor:
            raise ValueError("empty page cannot advance watermark")
        events, observations = self.prepare_rows(chat_id, rows, through_seq, position_field)
        if not filtered and observations and max(o["localId"] if position_field == "local_id" else int(o["sortSeq"]) for o in observations) != through_seq:
            raise ValueError("watermark must equal the last captured source boundary")
        self.spool.ingest(stream or chat_id, expected_cursor, through_seq, events, observations)
        return dict(captured=len(observations), inbound=len(events), cursor=through_seq)

    def prepare_rows(self, chat_id, rows, through_seq, position_field):
        events, observations = [], []
        for raw in rows:
            seq = integer(raw.get("sort_seq"), "sort_seq")
            local_id = integer(raw.get("local_id"), "local_id")
            shard = required(raw.get("shard"), "shard")
            position = integer(raw.get(position_field), position_field)
            if position > through_seq:
                raise ValueError("page crosses committed boundary")
            created_at = raw.get("create_time")
            if isinstance(created_at, bool) or not isinstance(created_at, (int, float)) or created_at < 0:
                raise ValueError("create_time invalid")
            sent_at = int(created_at * 1000)
            source_type = raw.get("type")
            media_kind = MEDIA_TYPES.get(source_type)
            is_pat = source_type == "拍一拍" and raw.get("is_pat") is True
            text = raw.get("content")
            if media_kind is None:
                if not isinstance(text, str):
                    raise ValueError("capture expects decoded source content")
            elif text is not None and not isinstance(text, str):
                raise ValueError("capture expects decoded source content")
            source_id = source_event_id(self.spool.account_id, self.spool.generation, chat_id, shard, local_id)
            sender = raw.get("sender_username")
            disposition = "pat" if is_pat else ("text" if media_kind is None else "media")
            if media_kind is None and not is_pat:
                if source_type != "文本":
                    disposition = "unsupported"
            if disposition in ("text", "media", "pat") and (not isinstance(sender, str) or not sender.strip()):
                disposition = "unresolved-sender"
            elif disposition in ("text", "media", "pat") and sender == self.self_id:
                disposition = "self"
            elif disposition == "pat" and raw.get("patted_self") is not True:
                disposition = "unsupported"
            common = dict(version=1, accountId=self.spool.account_id, generation=self.spool.generation, chatId=chat_id,
                          chatType="group" if chat_id.endswith("@chatroom") else "private", sentAt=sent_at,
                          sourceCursor=str(seq) if position_field == "sort_seq" else encoded(dict(shard=shard, localId=local_id, sortSeq=str(seq))))
            group = self.test_group if self.test_group and self.test_group["chatId"] == chat_id else None
            if disposition == "pat":
                if group:
                    disposition = "test-group-observation"
                elif common["chatType"] == "private" and sender != chat_id:
                    disposition = "unsupported"
            if common["chatType"] == "group" and disposition in ("text", "media"):
                if disposition == "text":
                    for separator in (":\r\n", ":\n"):
                        if text.startswith(sender + separator):
                            text = text[len(sender + separator):]
                            break
                # 群里的图只有真实 @ 才成回合；不 @ 的图只进观察，不烧算力。文字照常上行，由接话决策过滤。
                if group:
                    if raw.get("mentioned_self") is not True:
                        disposition = "test-group-observation"
                elif media_kind is not None and not raw.get("continuous_group") and raw.get("mentioned_self") is not True and raw.get("group_anchor_id") is None:
                    disposition = "group-observation"
            quote = {}
            if common["chatType"] == "group" and not group and raw.get("is_quote") and disposition == "text":
                quote = {"isQuote": True, **{key: raw[key] for key in ("quotedSourceId", "quotedSenderId", "quoteToSelf") if key in raw}}
            mentioned_obs = {"mentionedSelf": True} if (common["chatType"] == "group" and not group and disposition == "text" and raw.get("mentioned_self") is True) else {}
            pat_obs = (
                {
                    "isPat": True,
                    "pattedSelf": True,
                    "patFrom": sender,
                    "pattedUser": raw.get("patted_username", ""),
                    "patChat": raw.get("pat_chat", ""),
                    "patTitleHash": raw.get("pat_title_hash", ""),
                }
                if disposition == "pat"
                else {}
            )
            group_trigger = raw.get("group_trigger")
            record_image_media = (
                self.media is not None
                and raw.get("continuous_group")
                and disposition == "media"
                and media_kind == "image"
            )
            fetched_media = None
            if disposition == "media" and (group_trigger != "observe" or record_image_media):
                if media_kind == "image" and hasattr(self.spool, "source_observation"):
                    existing = self.spool.source_observation(source_id)
                    existing_media = existing.get("media") if existing else None
                    if isinstance(existing_media, dict):
                        path = existing_media.get("path")
                        parts = existing_media.get("parts")
                        if (
                            isinstance(path, str) and path.strip() and Path(path).is_file()
                            and ("parts" not in existing_media or (
                                isinstance(parts, list) and parts
                                and all(isinstance(p, str) and p.strip() and Path(p).is_file() for p in parts)
                            ))
                        ):
                            fetched_media = existing_media
                if fetched_media is None:
                    fetched_media = media_metadata(self.media, chat_id, local_id, media_kind, shard)
            media_obs = {"media": fetched_media} if record_image_media and fetched_media is not None else {}
            observations.append(dict(common, sourceId=source_id, shard=shard, localId=local_id, sourceType=source_type,
                                     senderId=None if (group and disposition != "text") else sender,
                                     text="" if group and disposition != "text" else (text or ""),
                                     disposition=disposition, sortSeq=str(seq), **quote, **mentioned_obs, **pat_obs, **media_obs))
            if (source_type in ("系统", "系统消息", "撤回消息", "revokemsg") or raw.get("local_type") in (10000, 10002)) and self.is_recall(text):
                # A replay can revisit an existing identity inside an otherwise complete page.
                observations[-1]["disposition"] = "recall-notice"
                continue
            if group_trigger == "observe":
                continue
            if disposition == "pat":
                event = dict(common, eventId=source_id, senderId=sender, kind="pat", patKind="call", text=text or "")
                if common["chatType"] == "group":
                    event["mentionedSelf"] = False
                    if raw.get("group_trigger"):
                        event["groupTrigger"] = raw["group_trigger"]
                events.append(event)
            elif disposition == "text":
                event = dict(common, eventId=source_id, senderId=sender, kind="text", text=text, **quote)
                if common["chatType"] == "group":
                    event["mentionedSelf"] = raw.get("mentioned_self") is True
                    if raw.get("group_trigger"):
                        event["groupTrigger"] = raw["group_trigger"]
                    if raw.get("group_anchor_id"):
                        event["groupAnchorId"] = raw["group_anchor_id"]
                events.append(event)
            elif disposition == "media":
                # 图只带路径与大小，二进制不进 SQLite；取不到图也算一条事件，正文降级成占位。
                event = dict(common, eventId=source_id, senderId=sender, kind=media_kind,
                             text=PLACEHOLDERS.get(media_kind, "[媒体]"),
                             media=fetched_media)
                if common["chatType"] == "group":
                    event["mentionedSelf"] = raw.get("mentioned_self") is True
                    if raw.get("group_trigger"):
                        event["groupTrigger"] = raw["group_trigger"]
                    if raw.get("group_anchor_id"):
                        event["groupAnchorId"] = raw["group_anchor_id"]
                events.append(event)
        return events, observations
