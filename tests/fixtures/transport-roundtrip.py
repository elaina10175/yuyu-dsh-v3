"""脱敏跨语言故障夹具；不是生产 transport，绝不导入 UIA/微信。"""
from pathlib import Path
from http.client import RemoteDisconnected
import json
import os
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "transport" / "python"))
from yuyu_transport.spool import Spool
from yuyu_transport.owner import AccountOwner
from yuyu_transport.host_client import HostClient

url, root = sys.argv[1:]
token = os.environ.pop("YUYU_FIXTURE_TOKEN")
client = HostClient(url, token, "fixture-account", "epoch-a")
file = str(Path(root) / "spool.sqlite")
with AccountOwner(Path(root) / "owners", "fixture-account"):
    spool = Spool(file, "fixture-account", "epoch-a")
    spool.initialize_cursor("chat-a", 0)
    event = dict(version=1, eventId="event-a", accountId="fixture-account", generation="epoch-a", chatType="group",
                 chatId="chat-a", senderId="sender-a", sourceCursor="event-a", sentAt=1000, kind="text", text="同一句话")
    spool.ingest("chat-a", 0, 1, [event])
    try:
        client.pump_events(spool)
    except RemoteDisconnected:
        assert len(spool.pending_events()) == 1
    else:
        raise AssertionError("expected the event acknowledgement connection to drop")
    assert client.pump_events(spool) == 1
    c = client.request("claim")["command"]
    spool.accept_command(c, 2000)
    host = client.request("executing", commandId=c["commandId"], leaseId=c["leaseId"])
    authorization = {k:host[k] for k in ("commandId", "leaseId", "executing")}
    spool.begin(c["commandId"], authorization, 2000)
    virtual_actions = 1  # 唯一虚拟动作。下面只补报回执，禁止再次调用动作。
    evidence = dict(kind="observed-self-message", messageId="fixture-message", observedAt=3000,
                    **{k:c[k] for k in ("accountId", "generation", "chatId", "chatType", "text")})
    spool.complete(c["commandId"], "confirmed", evidence)
    try:
        client.pump_receipts(spool)
    except RemoteDisconnected:
        assert len(spool.pending_receipts()) == 1
    else:
        raise AssertionError("expected the send receipt acknowledgement connection to drop")
    spool.close()
    spool = Spool(file, "fixture-account", "epoch-a")
    assert spool.accept_command(c, 4000) == "confirmed"
    replays = client.pump_receipts(spool)
    assert client.request("claim")["command"] is None
    pending = len(spool.pending_receipts())
    spool.close()
print(json.dumps(dict(virtualActions=virtual_actions, receiptReplays=replays, pendingReceipts=pending)))
