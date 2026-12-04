from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from yuyu_transport.spool import Spool
from yuyu_transport.sender import Sender
from yuyu_transport.database_reader import SourceUnavailable
from yuyu_transport.windows_uia import UIBlocked
from yuyu_transport.wechat_snapshots import WeChatSnapshots
from test_spool import command as group_command
def command():
    return dict(group_command(),chatType='private')


class Host:
    def request(self, route, **body):
        assert route == 'executing'
        return dict(body, executing=True)


class BlockedHost(Host):
    def __init__(self):
        self.receipts = []
    def request(self, route, **body):
        if route == 'executing':
            return dict(body, executing=True)
        if route == 'receipts':
            self.receipts.append(body['receipt'])
            return dict(version=1)
        raise AssertionError(route)


class UI:
    def __init__(self):
        self.actions = 0; self.blocked = False; self.after_write = None; self.after_commit = None
    def prepare(self, *_):
        if self.blocked:
            raise UIBlocked('draft busy or target mismatch')
    def write(self, text):
        if self.after_write:
            self.after_write()
    def commit(self, *, mark=None):
        if mark:
            mark('clickPosted')
        self.actions += 1
        if self.after_commit:
            self.after_commit()


class Evidence:
    def __init__(self):
        self.available = False
    def baseline(self, chat_id):
        return dict(at=1000,chatId=chat_id,accountId='fixture-account',generation='epoch-a',positions={'fixture':0})
    def find(self, c, baseline):
        if not self.available:
            return None
        return dict(kind='observed-self-message',messageId='fixture-'+c['commandId'],observedAt=3000,
                    **{k:c[k] for k in ('accountId','generation','chatId','chatType','text')})


class SenderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='yuyu-sender-')
        self.file = str(Path(self.temp.name)/'spool.sqlite')
        self.spool = Spool(self.file,'fixture-account','epoch-a'); self.stop = threading.Event()
        self.ui, self.evidence = UI(), Evidence()
        self.sender = self.make_sender()
    def make_sender(self):
        return Sender(self.spool,Host(),self.ui,self.evidence,[dict(chatId='chat-a',displayName='fixture',alias='fixture')],self.stop,clock=lambda:2000,ack_seconds=0)
    def tearDown(self):
        self.spool.close(); self.temp.cleanup()

    def proactive_group_sender(self, verify_group=None, host=None):
        peer = dict(chatId='chat-a', chatType='group', displayName='fixture', groupMode='regular',
                    triggerSenderId='fixture-configured-member')
        return Sender(self.spool, host or Host(), self.ui, self.evidence, [peer], self.stop,
                      clock=lambda: 2000, ack_seconds=0, verify_group=verify_group)

    def test_proactive_group_retains_prepare_membership_memory_and_confirmed_evidence(self):
        stages = []
        proof = {'sourceEventId': 'fixture-source'}
        self.evidence.memory_sources_current = lambda sources: stages.append(('memory', sources))
        self.evidence.group_origin_current = lambda *_: self.fail('synthetic origin cannot be read from WeChat')
        baseline = self.evidence.baseline
        self.evidence.baseline = lambda chat: stages.append(('baseline', chat)) or baseline(chat)
        self.ui.prepare = lambda account, target, focus: stages.append(('prepare', account, target['chatId'], focus))
        self.ui.after_write = lambda: stages.append(('write',))
        self.ui.after_commit = lambda: (stages.append(('commit',)), setattr(self.evidence, 'available', True))
        sender = self.proactive_group_sender(lambda target: stages.append(('verify', target['triggerSenderId'])) or 4)
        cmd = dict(group_command(), proactiveOrigin=True, sourceEventId='proactive:fixture-share',
                   senderId='fixture-account', memorySources=[proof])
        self.assertEqual(sender.process(cmd), 'confirmed')
        self.assertEqual(stages, [('memory', [proof]), ('verify', 'fixture-account'),
                                 ('prepare', 'fixture-account', 'chat-a', 'background-only'),
                                 ('baseline', 'chat-a'), ('memory', [proof]), ('write',), ('memory', [proof]), ('commit',)])
        self.assertEqual(self.spool.pending_receipts()[0]['evidence']['kind'], 'observed-self-message')

    def test_proactive_group_rejects_foreground_policy_and_missing_or_changed_membership(self):
        cmd = dict(group_command(), proactiveOrigin=True, sourceEventId='proactive:fixture-dynamic', senderId='fixture-account')
        sender = self.proactive_group_sender(lambda _: self.fail('foreground policy must block first'))
        self.assertEqual(sender.process(dict(cmd, focusPolicy='foreground-allowed')), 'blocked:ui-guard')
        sender = self.proactive_group_sender()
        self.assertEqual(sender.process(dict(cmd, commandId='missing-verifier')), 'blocked:ui-guard')

        def changed(_):
            raise SourceUnavailable('test group membership changed')

        sender = self.proactive_group_sender(changed, BlockedHost())
        self.assertEqual(sender.process(dict(cmd, commandId='left-group')), 'blocked:target-mismatch')
        self.assertEqual(self.ui.actions, 0)

    def test_proactive_group_memory_guard_can_block_before_prepare(self):
        proof = {'sourceEventId': 'fixture-source'}
        self.evidence.memory_sources_current = lambda sources: sources[0]['sourceEventId']
        sender = self.proactive_group_sender(lambda _: self.fail('memory proof must block first'), BlockedHost())
        cmd = dict(group_command(), proactiveOrigin=True, sourceEventId='proactive:fixture-share',
                   senderId='fixture-account', memorySources=[proof])
        self.assertEqual(sender.process(cmd), 'blocked:memory-source-changed')
        self.assertEqual(self.ui.actions, 0)

    def test_spoofed_proactive_flag_does_not_bypass_group_or_private_source_checks(self):
        groups = []
        self.evidence.group_origin_current = lambda *_: groups.append(True) or len(groups) == 1
        sender = self.proactive_group_sender(lambda _: 4, BlockedHost())
        cmd = dict(group_command(), proactiveOrigin=True, sourceEventId='fixture-real-source', senderId='fixture-member')
        self.assertEqual(sender.process(cmd), 'blocked:group-source-changed')
        self.assertEqual(groups, [True, True])
        self.evidence.private_origin_current = lambda _: False
        self.sender.host = BlockedHost()
        self.assertEqual(self.sender.process(dict(command(), commandId='fixture-private-spoof', proactiveOrigin=True,
            sourceEventId='fixture-real-source', sourceCursor='fixture-cursor')), 'blocked:source-changed')
        self.assertEqual(self.ui.actions, 0)

    def test_proactive_private_bypasses_synthetic_source_and_stops_on_host_cancellation(self):
        class CancelledHost(BlockedHost):
            def request(self, route, **body):
                return dict(body, executing=False) if route == 'executing' else super().request(route, **body)

        self.sender.host = CancelledHost()
        verified = []
        self.sender.verify_proactive_private = lambda target: verified.append(target['chatId'])
        self.evidence.private_origin_current = lambda _: self.fail('synthetic private source must not be checked')
        self.ui.after_write = lambda: self.fail('cancelled command must not write')
        cmd = dict(command(), proactiveOrigin=True, sourceEventId='proactive:fixture-outreach', senderId='fixture-account')
        self.assertEqual(self.sender.process(cmd), 'blocked:proactive-cancelled')
        self.assertEqual(verified, ['chat-a'])
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'failed')

    def test_proactive_contact_name_must_identify_exactly_the_selected_chat(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE contact(username TEXT, nick_name TEXT, remark TEXT)')
        db.execute('INSERT INTO contact VALUES (?,?,?)', ('fixture-target', 'Fixture contact', ''))
        verify = WeChatSnapshots._verify_proactive_contact_name
        verify(db, dict(chatId='fixture-target', displayName='Fixture contact'))
        with self.assertRaises(SourceUnavailable):
            verify(db, dict(chatId='fixture-other', displayName='Fixture contact'))
        db.execute('INSERT INTO contact VALUES (?,?,?)', ('fixture-other', 'Another fixture', 'Fixture contact'))
        with self.assertRaises(SourceUnavailable):
            verify(db, dict(chatId='fixture-target', displayName='Fixture contact'))

    def test_proactive_contact_rejects_normalized_nick_or_remark_collisions(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE contact(username TEXT, nick_name TEXT, remark TEXT)')
        db.execute('INSERT INTO contact VALUES (?,?,?)', ('fixture-target', 'Fixture contact(2)', ''))
        verify = WeChatSnapshots._verify_proactive_contact_name
        verify(db, dict(chatId='fixture-target', displayName='Fixture contact(2)'))
        with self.assertRaises(SourceUnavailable):
            verify(db, dict(chatId='fixture-target', displayName='Fixture contact'))
        db.execute('INSERT INTO contact VALUES (?,?,?)', ('fixture-other', 'Another fixture', 'Fixture contact（ 4 ）'))
        with self.assertRaisesRegex(SourceUnavailable, 'identity changed or ambiguous'):
            verify(db, dict(chatId='fixture-target', displayName='Fixture contact(2)'))

    def test_zero_focus_preclick_failures_close_commands_and_release_single_flight(self):
        reasons = ('Input_Unreadable', 'encoding unverified', 'draft_mismatch', 'chat-mismatch',
                   'chat-not-found', 'no-input-field', 'no-send-button', 'input-not-empty',
                   'tree-not-ready', 'gbk-unsupported', 'uipi-denied')
        self.evidence.find = lambda *_: self.fail('definite pre-click failure needs no evidence read')
        for i, reason in enumerate(reasons):
            with self.subTest(reason=reason):
                def commit(**_):
                    raise UIBlocked('zero focus send failed: ' + reason)
                self.ui.commit = commit
                cmd = dict(command(), commandId=f'fixture-zero-{i}')
                normalized = reason.lower().replace('_', '-').replace(' ', '-')
                self.assertEqual(self.sender.process(cmd), 'blocked:zero-' + normalized)
                self.assertEqual(self.spool.pending_receipts()[-1]['status'], 'failed')
                row = self.spool.db.execute('SELECT state FROM commands WHERE command_id=?', (cmd['commandId'],)).fetchone()
                self.assertEqual(row['state'], 'failed')

    def test_ambiguous_zero_focus_results_reconcile_and_never_repeat_action(self):
        def exercise(detail, i):
            with tempfile.TemporaryDirectory(prefix='yuyu-zero-focus-fixture-') as folder:
                spool = Spool(str(Path(folder) / 'spool.sqlite'), 'fixture-account', 'epoch-a')
                try:
                    def commit(**_):
                        ui.actions += 1
                        raise UIBlocked('zero focus send failed: ' + detail)
                    ui = UI()
                    ui.commit = commit
                    sender = Sender(spool, Host(), ui, Evidence(), [dict(chatId='chat-a', displayName='fixture')],
                                    self.stop, clock=lambda: 2000, ack_seconds=0)
                    cmd = dict(command(), commandId=f'fixture-ambiguous-{i}')
                    self.assertEqual(sender.process(cmd), 'unknown')
                    self.assertEqual(sender.process(cmd), 'unknown')
                    self.assertEqual(ui.actions, 1)
                    self.assertEqual(spool.pending_receipts()[0]['status'], 'unknown')
                finally:
                    spool.close()
        for i, detail in enumerate(('residue-left', 'input_dirty', 'error:synthetic')):
            with self.subTest(detail=detail):
                exercise(detail, i)

    def test_historical_source_changes_before_preparation_or_commit(self):
        proof = {'sourceEventId': 'wxdb:historical-fixture'}
        first = dict(command(), memorySources=[proof])
        host = BlockedHost()
        self.sender.host = host
        self.evidence.memory_sources_current = lambda _: proof['sourceEventId']
        self.assertEqual(self.sender.process(first), 'blocked:memory-source-changed')
        self.assertEqual(self.ui.actions, 0)
        self.assertEqual(host.receipts[0]['evidence']['sourceEventId'], proof['sourceEventId'])
        self.spool.acknowledge_receipt(host.receipts[0])
        second = dict(first, commandId='second-command', leaseId='second-lease')
        checks = iter([None, None, proof['sourceEventId']])
        self.evidence.memory_sources_current = lambda _: next(checks)
        self.assertEqual(self.sender.process(second), 'blocked:memory-source-changed')
        self.assertEqual(self.ui.actions, 0)
        receipts = self.spool.pending_receipts()
        self.assertEqual(len(receipts), 1)
        self.assertEqual(receipts[0]['status'], 'failed')
        self.assertEqual(receipts[0]['evidence']['kind'], 'changed-memory-source')
    def test_busy_draft_or_wrong_target_does_not_authorize_action(self):
        self.ui.blocked = True
        self.assertEqual(self.sender.process(command()),'blocked:ui-guard')
        self.assertEqual(self.ui.actions,0)
        self.assertEqual(self.spool.db.execute('SELECT state FROM commands').fetchone()[0],'received')
    def test_clear_input_without_database_evidence_is_unknown_and_not_retried(self):
        self.assertEqual(self.sender.process(command()),'unknown')
        self.assertEqual(self.sender.process(command()),'unknown')
        self.assertEqual(self.ui.actions,1)
    def test_stop_before_commit_prevents_click_and_closes_command(self):
        self.ui.after_write = self.stop.set
        self.assertEqual(self.sender.process(command()),'stopped')
        self.assertEqual(self.ui.actions,0)
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'failed')

    def test_final_source_read_retries_then_sends_once(self):
        checks = iter([True, SourceUnavailable('snapshot changed'), True])

        def source_current(_):
            result = next(checks)
            if isinstance(result, Exception):
                raise result
            return result

        self.evidence.private_origin_current = source_current
        self.ui.after_commit = lambda:setattr(self.evidence, 'available', True)
        cmd = dict(command(), sourceCursor='fixture')
        self.assertEqual(self.sender.process(cmd), 'confirmed')
        self.assertEqual(self.ui.actions, 1)

    def test_final_source_read_failure_releases_chat_without_click(self):
        checks = 0

        def source_current(_):
            nonlocal checks
            checks += 1
            if checks > 1:
                raise SourceUnavailable('snapshot unavailable')
            return True

        self.evidence.private_origin_current = source_current
        cmd = dict(command(), sourceCursor='fixture')
        self.assertEqual(self.sender.process(cmd), 'blocked:source-unavailable')
        self.assertEqual(checks, 4)
        self.assertEqual(self.ui.actions, 0)
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'failed')
        self.evidence.private_origin_current = lambda _: True
        self.ui.after_commit = lambda:setattr(self.evidence, 'available', True)
        self.assertEqual(self.sender.process(dict(cmd, commandId='next', leaseId='next-lease')), 'confirmed')
        self.assertEqual(self.ui.actions, 1)
    def test_positive_database_evidence_confirms_once(self):
        self.ui.after_commit = lambda:setattr(self.evidence,'available',True)
        self.assertEqual(self.sender.process(command()),'confirmed')
        timing = self.spool.db.execute('SELECT * FROM delivery_timing').fetchone()
        self.assertEqual(timing['outcome'], 'confirmed')
        self.assertEqual(timing['lease_id'], command()['leaseId'])
        import json
        marks = json.loads(timing['marks'])
        ordered = [marks[key] for key in ('initialSourceChecked', 'chatPrepared', 'baselineReady',
                    'finalSourceChecked', 'clickPosted', 'confirmationStarted', 'confirmed')]
        self.assertEqual(ordered, sorted(ordered))
        self.assertEqual(self.sender.process(command()),'confirmed')
        self.assertEqual(self.ui.actions,1)
    def test_exception_after_click_still_uses_evidence_without_second_action(self):
        def did_send():
            self.evidence.available = True
            raise RuntimeError('response lost')
        self.ui.after_commit = did_send
        self.assertEqual(self.sender.process(command()),'confirmed')
        self.assertEqual(self.ui.actions,1)
    def test_restart_recovers_attempt_baseline_and_reconciles_without_click(self):
        self.assertEqual(self.sender.process(command()),'unknown')
        self.spool.close(); self.spool = Spool(self.file,'fixture-account','epoch-a')
        self.sender = self.make_sender(); self.evidence.available = True
        self.sender.reconcile()
        self.assertEqual(self.spool.pending_receipts()[0]['status'],'confirmed')
        self.assertEqual(self.ui.actions,1)
    def test_stale_executing_stays_unknown_until_late_evidence(self):
        """进程内异常留下的 executing 必须回收：核对不到证据保留 unknown，且绝不重发。"""
        stale = dict(command(), commandId='stale', leaseId='lease-stale', leaseUntil=1000)
        self.spool.accept_command(stale, 0)
        self.spool.begin('stale', dict(commandId='stale', leaseId='lease-stale', executing=True), 0, attempt=None)
        self.sender.reconcile()
        row = self.spool.db.execute("SELECT state FROM commands WHERE command_id='stale'").fetchone()
        self.assertEqual(row['state'], 'unknown')
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'unknown')
        self.evidence.available = True
        self.sender.reconcile()
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'confirmed')
        self.assertEqual(self.ui.actions, 0)

    def test_begin_blocked_reports_failed_and_releases_transport(self):
        """begin 被同会话旧命令拒绝时，host 不能一直卡在 executing。"""
        blocker = dict(command(), commandId='blocker', leaseId='lease-blocker')
        self.spool.accept_command(blocker, 1000)
        host = BlockedHost()
        sender = Sender(self.spool, host, self.ui, self.evidence,
                        [dict(chatId='chat-a', displayName='fixture', alias='fixture')], self.stop,
                        clock=lambda: 2000, ack_seconds=0)
        self.assertEqual(sender.process(command()), 'blocked:begin-chat-busy')
        self.assertEqual(self.ui.actions, 0)
        self.assertEqual(host.receipts[-1]['status'], 'failed')
        row = self.spool.db.execute("SELECT state FROM commands WHERE command_id='c1'").fetchone()
        self.assertEqual(row['state'], 'failed')

    def test_failed_receipt_survives_host_disconnect_and_restart(self):
        class OfflineHost(Host):
            def request(self, route, **body):
                raise ConnectionError('fixture offline')
        self.evidence.private_origin_current = lambda _: False
        sender = Sender(self.spool, OfflineHost(), self.ui, self.evidence,
                        [dict(chatId='chat-a', displayName='fixture')], self.stop,
                        clock=lambda: 2000, ack_seconds=0)
        cmd = dict(command(), sourceCursor='source-1')
        self.assertEqual(sender.process(cmd), 'blocked:source-changed')
        self.spool.close()
        self.spool = Spool(self.file, 'fixture-account', 'epoch-a')
        self.assertEqual(self.spool.pending_receipts()[0]['status'], 'failed')
        self.assertEqual(self.spool.pending_receipts()[0]['leaseId'], cmd['leaseId'])
        self.assertEqual(self.ui.actions, 0)

    def test_regular_group_uses_command_sender_for_membership_check(self):
        # 常规群没有固定 triggerSenderId：成员核对要用本条消息的发送人，不能 KeyError。
        class GroupEvidence(Evidence):
            def __init__(self):
                super().__init__(); self.seen = []
            def baseline(self, chat_id):
                return dict(at=1000,chatId=chat_id,accountId='fixture-account',generation='epoch-a',positions={'fixture':0})
            def group_origin_current(self, c, peer):
                self.seen.append(dict(peer))
                return True
            def find(self, c, baseline):
                return dict(kind='observed-self-message',messageId='fixture-'+c['commandId'],observedAt=3000,
                            **{k:c[k] for k in ('accountId','generation','chatId','chatType','text')})
        evidence = GroupEvidence()
        verified = []
        def verify_group(target):
            verified.append(dict(target)); return 3
        peer = dict(chatId='chat-a',chatType='group',displayName='fixture',focusPolicy='background-only',groupMode='regular')
        sender = Sender(self.spool,Host(),self.ui,evidence,[peer],self.stop,
                        clock=lambda:2000,ack_seconds=0,verify_group=verify_group)
        cmd = dict(group_command(), senderId='wxid_member', anchorText='@羽羽 今天天气怎么样')
        self.assertEqual(sender.process(cmd),'confirmed')
        self.assertEqual(verified[0]['triggerSenderId'],'wxid_member')
        self.assertTrue(evidence.seen and evidence.seen[0]['groupMode'] == 'regular')
    def test_unexpected_error_blocks_one_command_not_the_bridge(self):
        def boom(_target):
            raise KeyError('triggerSenderId')
        peer = dict(chatId='chat-a',chatType='group',displayName='fixture',focusPolicy='background-only',groupMode='regular')
        sender = Sender(self.spool,Host(),self.ui,self.evidence,[peer],self.stop,
                        clock=lambda:2000,ack_seconds=0,verify_group=boom)
        self.assertEqual(sender.process(dict(group_command(), senderId='wxid_member')),'blocked:sender-keyerror')

    def test_private_source_recalled_is_blocked_before_any_action(self):
        """真机事故回归：私聊源消息撤回后，必须在「动手之前」就拒发。

        2026-11-07 20:41 实测：用户在私聊发「好的」又秒撤回，源行被原地改成
        revokemsg 系统消息。旧代码直到 write() 之后才发现，于是留了一条 unknown，
        把整个私聊会话堵了 8 分钟（直到 expire_stale_unknown 放行）。
        """
        checked = []

        class RecalledEvidence(Evidence):
            def private_origin_current(self, c):
                checked.append(c.get('commandId'))
                return False

        host = BlockedHost()
        sender = Sender(self.spool, host, self.ui, RecalledEvidence(),
                        [dict(chatId='chat-a', displayName='fixture', alias='fixture')], self.stop,
                        clock=lambda: 2000, ack_seconds=0)
        cmd = dict(command(), sourceCursor='{"shard":"message\\\\message_0.db","localId":696}',
                   sourceEventId='wxdb:' + 'a' * 64, senderId='wxid_friend', sentAt=1000, anchorText='好的')
        self.assertEqual(sender.process(cmd), 'blocked:source-changed')
        # 关键：一次动作都没做；源消息已变，不能把 received 留在队列里堵住后续消息
        self.assertEqual(self.ui.actions, 0)
        self.assertTrue(checked)
        self.assertEqual(host.receipts[-1]['status'], 'failed')
        self.assertEqual(self.spool.db.execute('SELECT state FROM commands').fetchone()[0], 'failed')

    def test_group_source_changed_is_failed_and_does_not_block(self):
        class GroupChanged(Evidence):
            def group_origin_current(self, c, peer):
                return False
        peer = dict(chatId='chat-a',chatType='group',displayName='fixture',focusPolicy='background-only',groupMode='regular')
        host = BlockedHost()
        sender = Sender(self.spool, host, self.ui, GroupChanged(), [peer], self.stop,
                        clock=lambda: 2000, ack_seconds=0, verify_group=lambda target: 3)
        cmd = dict(group_command(), senderId='wxid_member', anchorText='@羽羽 复活了吗')
        self.assertEqual(sender.process(cmd), 'blocked:group-source-changed')
        self.assertEqual(host.receipts[-1]['status'], 'failed')
        self.assertEqual(self.spool.db.execute('SELECT state FROM commands').fetchone()[0], 'failed')
