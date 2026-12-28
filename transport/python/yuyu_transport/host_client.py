"""仅本机 loopback 的协议客户端；不读模型凭据，不跟随重定向。"""
import http.client
import json
import time
from urllib.parse import urlsplit


def _wire(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


class HostRejected(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__("host protocol rejected request: HTTP %s" % status)


class HostClient:
    def __init__(self, base_url, token, account_id, generation):
        url = urlsplit(base_url)
        if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.path != "/yuyu/v1" or url.query or url.fragment or url.username or url.password:
            raise ValueError("host must be the exact loopback protocol endpoint")
        if not isinstance(token, str) or len(token.encode()) < 32 or "\r" in token or "\n" in token:
            raise ValueError("dedicated token required")
        self.oversized = {}
        self._retry_limit = 100
        self.port, self.token = url.port, token
        self.binding = dict(version=1, accountId=account_id, generation=generation)

    def request(self, route, **payload):
        if route not in ("events", "revocations", "claim", "defer", "executing", "receipts", "discover", "group-admit"):
            raise ValueError("unsupported route")
        if set(payload) & set(self.binding):
            raise ValueError("cannot override host binding")
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            body = _wire(dict(self.binding, **payload))
            connection.request("POST", "/yuyu/v1/" + route, body=body,
                               headers={"authorization": "Bearer " + self.token, "content-type": "application/json"})
            response = connection.getresponse()
            data = response.read(1048577)
            if response.status != 200:
                raise HostRejected(response.status)
            if len(data) > 1048576:
                raise RuntimeError("host response too large")
            result = json.loads(data)
            if result.get("version") != 1:
                raise RuntimeError("host protocol version mismatch")
            return result
        finally:
            connection.close()

    def verify_executing(self, command_id, lease_id):
        return self.request("executing", commandId=command_id, leaseId=lease_id, recheck=True)

    def admit_groups(self, events, *, max_bytes=420_000):
        if max_bytes <= 0:
            raise ValueError("invalid admission budget")
        limit = min(max_bytes, 524288)
        envelope = len(_wire(dict(self.binding, events=[])))
        accepted = set()

        def submit(batch):
            try:
                result = self.request("group-admit", events=batch).get("accepted")
            except HostRejected as exc:
                if exc.status != 413:
                    raise
                if len(batch) > 1:
                    mid = len(batch) // 2
                    submit(batch[:mid])
                    submit(batch[mid:])
                return
            known = {event["eventId"] for event in batch}
            if not isinstance(result, list) or any(not isinstance(item, str) or item not in known for item in result):
                raise RuntimeError("group admission response mismatch")
            accepted.update(result)

        batch, size = [], envelope
        for event in events:
            length = len(_wire(event))
            if envelope + length > limit:
                continue
            if batch and (len(batch) == 100 or size + 1 + length > limit):
                submit(batch)
                batch, size = [], envelope
            size += length + bool(batch)
            batch.append(event)
        if batch:
            submit(batch)
        return accepted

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

    def pump_events(self, spool, *, max_bytes=420_000, max_events=100, budget_batches=16):
        if min(max_bytes, max_events, budget_batches) <= 0:
            raise ValueError("invalid upload budget")
        limit = min(max_bytes, 524288)
        max_events = min(max_events, self._retry_limit, 100)
        self._retry_limit = 100
        envelope = len(_wire(dict(self.binding, events=[])))
        now = time.monotonic()
        self.oversized = {key: retry for key, retry in self.oversized.items() if retry > now}
        count = 0

        def quarantine(identity):
            self.oversized[identity] = time.monotonic() + 300
            spool.quarantine_oversized(identity, int(time.time() * 1000))

        def send(batch):
            nonlocal count, budget_batches
            if not batch or not budget_batches:
                return
            budget_batches -= 1
            try:
                receipts = self.request("events", events=batch).get("receipts")
            except HostRejected as exc:
                if exc.status != 413:
                    raise
                if len(batch) == 1:
                    quarantine(batch[0]["eventId"])
                    return
                middle = len(batch) // 2
                # Carry progress into the next step even with a one-request budget.
                if not budget_batches:
                    self._retry_limit = middle
                    return
                send(batch[:middle])
                send(batch[middle:])
                return
            if (not isinstance(receipts, list) or len(receipts) != len(batch)
                    or any(not isinstance(r, dict) or not isinstance(r.get("eventId"), str) for r in receipts)
                    or {r["eventId"] for r in receipts} != {e["eventId"] for e in batch}):
                raise RuntimeError("host receipt batch mismatch")
            spool.acknowledge_events(receipts)
            count += len(batch)

        # Bound both scanning and HTTP attempts. Quarantine never marks a row durable.
        events = spool.pending_events(exclude=self.oversized) if self.oversized else spool.pending_events()
        batch, size = [], envelope
        for event in events:
            length = len(_wire(event))
            if batch and (len(batch) >= max_events or size + 1 + length > limit):
                send(batch)
                if not budget_batches:
                    break
                batch, size = [], envelope
            if envelope + length > 524288:
                quarantine(event["eventId"])
                continue
            # A singleton may use the headroom between the soft target and protocol ceiling.
            size += length + bool(batch)
            batch.append(event)
        send(batch)
        return count

    def pump_revocations(self, spool):
        pending = spool.pending_revocations()
        for notice in pending:
            result = self.request("revocations", revocation=notice)
            if result.get("eventId") != notice["eventId"] or result.get("durable") is not True:
                raise RuntimeError("revocation receipt mismatch")
            spool.acknowledge_revocation(notice)
        return bool(pending and spool.pending_revocations())

    def pump_receipts(self, spool):
        count = 0
        for receipt in spool.pending_receipts():
            self.request("receipts", receipt=receipt)
            spool.acknowledge_receipt(receipt)
            count += 1
        return count
