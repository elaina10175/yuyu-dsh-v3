"""Decode WeChat 4.x pat (拍一拍, local_type=(62<<32)|49) messages safely."""
import hashlib
import re
from xml.etree import ElementTree


PAT_TYPE = (62 << 32) | 49
_FORBIDDEN_XML = re.compile(r"<!(?!\[CDATA\[)")


def decode_pat_row(source, raw, maps, *, chat_id):
    value = source.decode(raw, maps)
    if "local_type" not in raw.keys() or raw["local_type"] != PAT_TYPE:
        return value
    xml = value.get("content")
    if not isinstance(xml, str) or len(xml) > 32768 or _FORBIDDEN_XML.search(xml):
        return value
    sender = value.get("sender_username")
    if isinstance(sender, str) and sender:
        for sep in (":\r\n", ":\n"):
            prefix = sender + sep
            if xml.startswith(prefix):
                xml = xml[len(prefix):]
                break
    try:
        root = ElementTree.fromstring(xml.strip())
    except ElementTree.ParseError:
        return value
    app = root if root.tag == "appmsg" else root.find("appmsg") if root.tag == "msg" else None
    if app is None or (app.findtext("type") or "").strip() != "62":
        return value
    patinfo = app.find("patinfo")
    if patinfo is None:
        return value
    from_user = (patinfo.findtext("fromusername") or "").strip()
    patted_user = (patinfo.findtext("pattedusername") or "").strip()
    pat_chat = (patinfo.findtext("chatusername") or "").strip()
    title = (app.findtext("title") or "").strip()
    if not from_user:
        return value
    if isinstance(sender, str) and sender and sender != from_user:
        return value
    is_group = chat_id.endswith("@chatroom")
    if pat_chat:
        allowed_chats = (chat_id,) if is_group else (chat_id, source.account_id)
        if pat_chat not in allowed_chats:
            return value
    if not is_group and from_user not in (chat_id, source.account_id):
        return value
    patted_self = (
        patted_user == source.account_id
        and from_user != source.account_id
        and (is_group or from_user == chat_id)
    )
    return dict(
        value,
        type="拍一拍",
        sender_username=from_user,
        content=title[:200] if title else "",
        is_pat=True,
        patted_self=patted_self,
        patted_username=patted_user,
        pat_chat=pat_chat,
        pat_title_hash=hashlib.sha256(title.encode("utf-8")).hexdigest() if title else "",
    )
