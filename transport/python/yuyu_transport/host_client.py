"""仅本机 loopback 的协议客户端；不读模型凭据，不跟随重定向。"""
import http.client
import json
from urllib.parse import urlsplit


class HostClient:
    def __init__(self, base_url, token, account_id, generation):
        url = urlsplit(base_url)
        if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.path != "/yuyu/v1" or url.query or url.fragment or url.username or url.password:
            raise ValueError("host must be the exact loopback protocol endpoint")
        if not isinstance(token, str) or len(token.encode()) < 32 or "\r" in token or "\n" in token:
            raise ValueError("dedicated token required")
        self.port, self.token = url.port, token
        self.binding = dict(version=1, accountId=account_id, generation=generation)

    def request(self, route, **payload):
        if route not in ("events", "claim", "executing", "receipts", "discover", "group-admit"):
            raise ValueError("unsupported route")
        if set(payload) & set(self.binding):
            raise ValueError("cannot override host binding")
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            body = json.dumps(dict(self.binding, **payload), ensure_ascii=False, allow_nan=False).encode()
            connection.request("POST", "/yuyu/v1/" + route, body=body,
                               headers={"authorization": "Bearer " + self.token, "content-type": "application/json"})
            response = connection.getresponse()
            data = response.read(1048577)
            if response.status != 200:
                raise RuntimeError("host protocol rejected request: HTTP %s" % response.status)
            if len(data) > 1048576:
                raise RuntimeError("host response too large")
            result = json.loads(data)
            if result.get("version") != 1:
                raise RuntimeError("host protocol version mismatch")
            return result
        finally:
            connection.close()

    def admit_groups(self, events):
        if not events:
            return set()
        result = self.request("group-admit", events=events).get("accepted")
        known = {event["eventId"] for event in events}
        if not isinstance(result, list) or any(not isinstance(item, str) or item not in known for item in result):
            raise RuntimeError("group admission response mismatch")
        return set(result)

    def active_groups(self):
        chats = self.request("group-admit", events=[]).get("chats")
        if not isinstance(chats, list) or any(not isinstance(chat, str) for chat in chats):
            raise RuntimeError("active group response mismatch")
        return set(chats)

    def group_batch_window(self, chat_id):
        window = self.request("group-admit", events=[], batchChatId=chat_id).get("window")
        if window is not None and (not isinstance(window, dict)
                                   or not isinstance(window.get("anchorId"), str)
                                   or type(window.get("sentAt")) is not int
                                   or type(window.get("until")) is not int):
            raise RuntimeError("invalid group batch window")
        return window

    def pump_events(self, spool):
        events = spool.pending_events()
        if not events:
            return 0
        result = self.request("events", events=events)
        receipts = result.get("receipts")
        if not isinstance(receipts, list) or len(receipts) != len(events) or sorted(r.get("eventId", "") for r in receipts) != sorted(e["eventId"] for e in events):
            raise RuntimeError("host receipt batch mismatch")
        spool.acknowledge_events(receipts)
        return len(receipts)

    def pump_receipts(self, spool):
        count = 0
        for receipt in spool.pending_receipts():
            self.request("receipts", receipt=receipt)
            spool.acknowledge_receipt(receipt)
            count += 1
        return count
