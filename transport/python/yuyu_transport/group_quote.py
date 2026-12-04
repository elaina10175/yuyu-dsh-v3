"""Decode WeChat subtype 57 and resolve its target inside the verified group table."""
import re
from xml.etree import ElementTree

from .capture import source_event_id


QUOTE_TYPE = (57 << 32) | 49


def decode_group_row(source, raw, maps):
    value = source.decode(raw, maps)
    if "local_type" not in raw.keys() or raw["local_type"] != QUOTE_TYPE:
        return value
    xml = value.get("content")
    if not isinstance(xml, str) or len(xml) > 32768 or "<!" in xml:
        return value
    for sep in (":\r\n", ":\n"):
        prefix = value["sender_username"] + sep
        if xml.startswith(prefix):
            xml = xml[len(prefix):]
            break
    try:
        root = ElementTree.fromstring(xml.strip())
    except ElementTree.ParseError:
        return value
    app = root if root.tag == "appmsg" else root.find("appmsg") if root.tag == "msg" else None
    if app is None or app.findtext("type") != "57" or app.find("refermsg") is None:
        return value
    text = (app.findtext("title") or "").strip()
    if not text:
        return value
    server_id = (app.findtext("refermsg/svrid") or "").strip()
    numeric_id = int(server_id) if re.fullmatch(r"[1-9][0-9]{0,18}", server_id) else 0
    return dict(value, type="文本", content=text, is_quote=True,
                mentioned_self=source.mentions_self(raw["source"]) if "source" in raw.keys() else False,
                quote_server_id=numeric_id if numeric_id <= 2**63 - 1 else 0)


def group_quote_target(conn, table, chat_id, source, value, maps):
    server_id = value.get("quote_server_id")
    if not server_id:
        return {}
    rows = conn.execute(
        f'SELECT local_id,real_sender_id,local_type FROM "{table}" '
        'WHERE server_id=? AND local_id<? LIMIT 2', (server_id, value["local_id"]),
    ).fetchall()
    if len(rows) != 1:
        return {}
    row = rows[0]
    sender = maps.get(row["real_sender_id"])
    if not sender or row["local_type"] in (10000, 10002):
        return {}
    return {
        "quotedSourceId": source_event_id(source.account_id, source.generation, chat_id, value["shard"], row["local_id"]),
        "quotedSenderId": sender,
        "quoteToSelf": sender == source.account_id,
    }
