"""Run the real sender and spool against the fixture's Node host with simulated UI."""
import json
import os
from pathlib import Path
import sys
from threading import Event

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'transport' / 'python'))
from yuyu_transport.host_client import HostClient
from yuyu_transport.sender import Sender
from yuyu_transport.spool import Spool

url, file, account, generation = sys.argv[1:]
host = HostClient(url, os.environ.pop('YUYU_FIXTURE_TOKEN'), account, generation)
spool = Spool(file, account, generation)
first = host.request('claim')['command']
now = first['leaseUntil'] - 30_000


class UI:
    def __init__(self):
        self.prepares = 0
        self.writes = []
        self.actions = 0

    def prepare(self, *_):
        self.prepares += 1
        if self.prepares == 1:
            assert spool.accept_command(first, now) == 'received'
            print('preparing', flush=True)
            assert sys.stdin.readline().strip() == 'resume'

    def write(self, text):
        self.writes.append(text)

    def commit(self, *, mark):
        self.actions += 1


class Evidence:
    def baseline(self, chat_id):
        return {'chatId': chat_id}

    def group_origin_current(self, *_):
        return True

    def memory_sources_current(self, _):
        return None

    def find(self, command, _):
        assert ui.actions == 1
        return dict(kind='observed-self-message', messageId='fixture-urgent-confirmed', observedAt=now,
                    **{key: command[key] for key in ('accountId', 'generation', 'chatId', 'chatType', 'text')})


ui = UI()
sender = Sender(spool, host, ui, Evidence(), [dict(chatId=first['chatId'], chatType='group', displayName='fixture-group')],
                Event(), clock=lambda: now, ack_seconds=0, verify_group=lambda _: 4)
try:
    old_outcome = sender.process(first)
    assert old_outcome == 'cancelled-before-executing', old_outcome
    assert spool.accept_command(first, now) == 'failed'
    assert ui.writes == []
    urgent = host.request('claim')['command']
    now = urgent['leaseUntil'] - 30_000
    assert urgent['chatId'] == first['chatId'] and now < first['leaseUntil']
    urgent_outcome = sender.process(urgent)
    assert urgent_outcome == 'confirmed', urgent_outcome
    assert spool.accept_command(urgent, now) == 'confirmed'
    assert host.pump_receipts(spool) == 2
    assert not spool.pending_receipts()
    print(json.dumps(dict(urgentSource=urgent['sourceEventId'], writes=ui.writes, actions=ui.actions)))
finally:
    spool.close()
