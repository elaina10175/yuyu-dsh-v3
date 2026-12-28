"""零焦点通道（移植自 v1 bg_sender）接入 v3 后的行为约定。

真机踩过的坑：v3 原来在群聊里强制把微信切前台，再用真实鼠标点「发送」，结果用户
的会话页被弄没。这组用例把「群聊必须走 zero_focus.send、不得回落到前台路径」钉住。
"""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from yuyu_transport.windows_uia import UIBlocked, ZeroFocusUI  # noqa: E402


class _FakeZero:
    """替身：记录 send 调用，不发真消息。"""

    MIN_NODES = 20

    def __init__(self, *, send_result=(True, 'sent'), chat='测试群'):
        self.send_result = send_result
        self.chat = chat
        self.calls = []

    def __getitem__(self, key):
        return getattr(self, key)

    def __contains__(self, key):
        return hasattr(self, key)

    def get(self, key, default=None):
        return getattr(self, key, default)

    # 对应 zero_focus 模块里的同名函数
    def _ensure_tree(self, hwnd, log=None, unhide=True, want_edit=False, *, expected_pid=None):
        self.tree_pid = expected_pid
        return {'nodes': [object()] * 30, 'edit': object(), 'chat': self.chat, 'value': ''}

    def read_ui(self, hwnd):
        return {'nodes': [object()] * 30, 'edit': object(), 'chat': self.chat, 'value': ''}

    def _chat_is_target(self, current, aliases, *, exact=False):
        from yuyu_transport.chat_names import norm_chat_name
        normalize = norm_chat_name if exact else str
        return (normalize(current) in [normalize(a) for a in aliases], current)

    def open_chat(self, sender, aliases, timeout=6.0, log=None, restore_to=0, *, exact=False, expected_pid=None):
        self.chat_pid = expected_pid
        self.calls.append(('open_chat', list(aliases), exact) if exact else ('open_chat', list(aliases)))
        self.chat = list(aliases)[0]
        return True

    def WeChatSender(self, hwnd):
        return object()

    def _is_blank(self, value):
        return isinstance(value, str) and value.strip() == ''

    def send(self, text, chat=None, hwnd=0, **kwargs):
        self.calls.append(('send', text, chat, hwnd))
        return self.send_result


class ZeroFocusGroupPathTests(unittest.TestCase):
    def _ui(self, zero):
        ui = ZeroFocusUI.__new__(ZeroFocusUI)
        ui._zero = zero
        ui.draft = None
        ui.prepared = None
        ui.verify_group_window = Mock()
        # 真实例上 engine 是绑定时注入的；测试里给个占位，好把「不许调用」的方法换成桩。
        ui.engine = type('Engine', (), {})()
        ui.engine._activate = lambda *a, **k: None
        ui.engine._click_at = lambda *a, **k: None
        return ui

    def test_proactive_prepare_passes_exact_selection_for_number_suffix(self):
        zero = _FakeZero(chat='Fixture number')
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 123, 'ProcessId': 456})()
        ui.prepare('fixture-account', {'chatType': 'private', 'displayName': 'Fixture number(2)', 'proactiveOrigin': True},
                   'background-only')
        self.assertIn(('open_chat', ['Fixture number(2)'], True), zero.calls)
        self.assertEqual((zero.tree_pid, zero.chat_pid), (456, 456))

    @unittest.skipUnless(sys.platform == 'win32', 'Windows zero-focus module')
    def test_exact_number_suffix_match_and_tied_list_rows_never_click(self):
        from yuyu_transport import zero_focus
        self.assertTrue(zero_focus._chat_is_target('Fixture name', ['Fixture name（2）'], exact=True)[0])
        self.assertFalse(zero_focus._chat_is_target('Fixture name longer', ['Fixture name（2）'], exact=True)[0])
        sender = Mock()
        for current in ('Unrelated fixture', 'Fixture name'):
            with patch.object(zero_focus, 'read_ui', return_value={'chat': current,
                    'rows': [('Fixture name', Mock()), ('Fixture name(2)', Mock())]}):
                self.assertFalse(zero_focus.open_chat(sender, ['Fixture name(2)'], exact=True))
        sender.click_screen.assert_not_called()

    def test_group_write_defers_and_commit_uses_zero_focus(self):
        zero = _FakeZero()
        ui = self._ui(zero)
        ui.prepared = (1234, 42, {'chatType': 'group', 'displayName': '测试群'})
        ui.write('在呢。')
        # 群聊不立刻打字（真打字在 zero_focus.send 里一次完成）
        self.assertEqual(zero.calls, [])
        self.assertEqual(ui.draft, '在呢。')
        ui.commit()
        self.assertEqual(zero.calls, [('send', '在呢。', '测试群', 1234)])
        self.assertIsNone(ui.draft)

    def test_zero_focus_failure_raises_explicit_diagnostic(self):
        zero = _FakeZero(send_result=(False, 'tree_not_ready'))
        ui = self._ui(zero)
        ui.prepared = (1234, 42, {'chatType': 'group', 'displayName': '测试群'})
        ui.draft = '在呢。'
        with self.assertRaises(UIBlocked) as caught:
            ui.commit()
        self.assertIn('zero focus send failed', str(caught.exception))
        self.assertIn('tree_not_ready', str(caught.exception))

    def test_private_chat_also_goes_through_zero_focus(self):
        """私聊必须和群聊一样走零焦点。

        真机事故（2026-11-07 22:36）：用户发 H4 三条记忆命令时又出现「把微信页面关了」。
        根因是 `WindowsUI.prepare()` 里 `_activate()` 抢前台 + `_click_at()` 真实移动
        鼠标点头像。私聊是最高频路径，不能留这条老路。
        """
        zero = _FakeZero()
        ui = self._ui(zero)
        ui.prepared = (1234, 42, {'chatType': 'private', 'displayName': '灰的尖顶帽'})
        ui.write('在呢。')
        self.assertEqual(zero.calls, [])          # 不立刻打字
        self.assertEqual(ui.draft, '在呢。')
        ui.commit()
        self.assertEqual(zero.calls, [('send', '在呢。', '灰的尖顶帽', 1234)])
        self.assertIsNone(ui.draft)

    def test_prepare_private_never_touches_foreground_or_account_profile(self):
        """`prepare()` 私聊分支不许调 account_profile / _activate / _click_at。"""
        zero = _FakeZero(chat='灰的尖顶帽')
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 1234, 'ProcessId': 42})()
        touched = []

        def forbidden(name):
            def inner(*a, **k):
                touched.append(name)
                raise AssertionError(f'私聊 prepare 不允许调用 {name}()')
            return inner

        ui.account_profile = forbidden('account_profile')
        ui.engine._activate = forbidden('_activate')
        ui.engine._click_at = forbidden('_click_at')
        ui.prepared = None
        ui.prepare('wxid_test', {'chatType': 'private', 'displayName': '灰的尖顶帽'},
                   'foreground-allowed')
        self.assertEqual(touched, [])
        self.assertEqual(ui.prepared[0], 1234)
        self.assertEqual(ui.prepared[2]['chatType'], 'private')

    def test_non_group_prepared_does_not_use_zero_focus(self):
        zero = _FakeZero()
        ui = self._ui(zero)
        ui.prepared = (1234, 42, {'chatType': 'sticker', 'displayName': '灰的尖顶帽'})
        # 既不是私聊也不是群聊时仍走老路径，不误发。
        self.assertNotIn(('send', '在呢。', '灰的尖顶帽', 1234), zero.calls)

    def test_prepare_group_switches_chat_through_zero_focus_not_foreground(self):
        zero = _FakeZero(chat='别的群')
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 1234, 'ProcessId': 42})()
        ui.profile_id = lambda report: 'wxid_test'
        ui.account_profile = lambda account_id: {}
        ui.prepared = None
        ui.prepare_group('wxid_test', {'chatType': 'group', 'displayName': '测试群',
                                       'groupMode': 'regular'}, 'background-only')
        self.assertIn(('open_chat', ['测试群'], True), zero.calls)
        self.assertEqual((zero.tree_pid, zero.chat_pid), (42, 42))
        self.assertEqual(ui.verify_group_window.call_args.kwargs, {'current_chat': '测试群'})
        self.assertEqual(ui.prepared[0], 1234)

    def test_prepare_group_rejects_when_chat_cannot_be_opened(self):
        zero = _FakeZero(chat='别的群')
        zero.open_chat = lambda sender, aliases, **kw: False
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 1234, 'ProcessId': 42})()
        ui.profile_id = lambda report: 'wxid_test'
        ui.account_profile = lambda account_id: {}
        ui.prepared = None
        with self.assertRaises(UIBlocked) as caught:
            ui.prepare_group('wxid_test', {'chatType': 'group', 'displayName': '测试群',
                                           'groupMode': 'regular'}, 'background-only')
        self.assertIn('test group chat could not be opened', str(caught.exception))


    def test_prepare_group_never_touches_foreground_or_escape(self):
        """真机事故回归：群聊 prepare 里绝不能碰 account_profile()。

        account_profile() 会 `_activate()` 抢前台、用真实鼠标点头像、最后发
        `{Escape}` —— Escape 在微信里等于「关掉当前会话回列表」，用户看到的就是
        「她把我的微信页面关了」。这条用例把「群聊路径不许调它」钉死。
        """
        zero = _FakeZero(chat='测试群')
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 1234, 'ProcessId': 42})()
        touched = []

        def forbidden(account_id):
            touched.append(account_id)
            raise AssertionError('prepare_group 不允许调用 account_profile()')

        ui.account_profile = forbidden
        ui.prepared = None
        ui.prepare_group('wxid_test', {'chatType': 'group', 'displayName': '测试群',
                                       'groupMode': 'regular'}, 'background-only')
        self.assertEqual(touched, [])
        self.assertEqual(ui.prepared[0], 1234)


class CharModeProbeTests(unittest.TestCase):
    """打字编码必须实测，不能只信版本号。

    真机事故：本机微信 4.1.15.56，v1 的版本表判成 GBK → 发出去的中文变成
    `ºÃÁË£¬ÄãÓÖÓÐÊ²Ã´ÊÂ¡£`（GBK 字节被当 Latin-1 显示）。实测 UTF-16 正常。
    """

    def setUp(self):
        from yuyu_transport import zero_focus
        self.z = zero_focus
        self._saved = zero_focus._MODE_CONFIRMED
        zero_focus._MODE_CONFIRMED = None
        # 这些用例会临时替换模块级函数/类；记录原值并在 tearDown 还原，
        # 否则会污染同进程后面的用例（踩过一次）。
        self._patched = {}
        self._patch('user32', Mock(IsIconic=lambda _: False, GetForegroundWindow=lambda: 0))

    def _patch(self, name, value):
        if name not in self._patched:
            self._patched[name] = getattr(self.z, name)
        setattr(self.z, name, value)

    def tearDown(self):
        self.z._MODE_CONFIRMED = self._saved
        for name, original in self._patched.items():
            setattr(self.z, name, original)

    def test_chat_input_legacy_and_redesign(self):
        aid = 'main_view_.input_column_.input_field_page_.input_field_content_.field_view_.input_field_'
        legacy = SimpleNamespace(AutomationId='chat_input_field', ClassName='mmui::ChatInputField')
        edit = SimpleNamespace(ControlTypeName='EditControl', ClassName='mmui::RedesignChatInputField',
                               AutomationId=aid, Name='测试群', GetValuePattern=lambda: SimpleNamespace(Value=''))
        viewport = SimpleNamespace(ControlTypeName='GroupControl', ClassName='QWidget',
                                   AutomationId=aid + '.qt_scrollarea_viewport')
        search = SimpleNamespace(ControlTypeName='EditControl', ClassName='mmui::XValidatorTextEdit',
                                 AutomationId='', Name='搜索')
        for ctrl in (legacy, edit, SimpleNamespace(AutomationId=aid), SimpleNamespace(ClassName=edit.ClassName)):
            self.assertTrue(self.z._is_chat_input(ctrl))
        for ctrl in (viewport, search, SimpleNamespace(AutomationId=viewport.AutomationId),
                     SimpleNamespace(ControlTypeName='GroupControl', AutomationId=aid)):
            self.assertFalse(self.z._is_chat_input(ctrl))
        self._patch('_uia', Mock())
        self._patch('_descendants', lambda _: [search, edit, viewport])
        info = self.z.read_ui(123)
        self.assertIs(info['edit'], edit)
        self.assertEqual((info['chat'], info['value']), ('测试群', ''))

    def test_same_input_reasons(self):
        initial = dict(chat='A', edit=Mock(), value='', ctrl=Mock(NativeWindowHandle=123, ProcessId=42))
        reason = self.z._same_input_reason
        self.assertIsNone(reason(123, initial, initial))
        for change, expected in [
            (dict(chat='B'), 'chat-name-changed'),
            (dict(rows=[('A', None)] * 2), 'chat-name-ambiguous'),
            (dict(edit=None), 'edit-missing'),
            (dict(edit=None, chat=None), 'edit-missing'),
            (dict(value=None), 'value-unreadable'),
            (dict(hwnd=456), 'hwnd-mismatch'),
            (dict(ctrl=Mock(NativeWindowHandle=123, ProcessId=43)), 'pid-mismatch'),
            (dict(edit=object()), 'no-element-interface'),
        ]:
            with self.subTest(expected=expected):
                self.assertEqual(reason(123, initial, {**initial, **change}), expected)
        plain = dict(initial, edit=object())
        other = dict(plain, edit=object())
        self.assertTrue(self.z._same_input(123, plain, other))
        self.assertEqual(reason(123, plain, other, clearing=True), 'no-element-interface')
        current = dict(initial, edit=Mock())
        client = Mock()
        compare = client.instance.return_value.IUIAutomation.CompareElements
        compare.side_effect = [True, False, RuntimeError()]
        with patch.dict(sys.modules, {'uiautomation.uiautomation': SimpleNamespace(_AutomationClient=client)}):
            self.assertIsNone(reason(123, initial, current))
            self.assertEqual(reason(123, initial, current), 'element-changed')
            self.assertEqual(reason(123, initial, current), 'compare-error')
        compare.assert_called_with(initial['edit'].Element, current['edit'].Element)

    def test_screen_reader_changes_are_not_persisted(self):
        z = self.z
        with patch.object(z._ScreenReader, '_on', False), patch.object(z._ScreenReader, '_prev', 0):
            z._ScreenReader.enable()
            z._ScreenReader.restore()
        writes = [c.args for c in z.user32.SystemParametersInfoW.call_args_list
                  if c.args[0] == z.SPI_SETSCREENREADER]
        self.assertEqual(writes, [(z.SPI_SETSCREENREADER, 1, None, 0),
                                  (z.SPI_SETSCREENREADER, 0, None, 0)])

    def test_gate_pulse_checks_pid_byte_and_dll_mtime(self):
        gate = Mock()
        gate._pid_from_hwnd.return_value = 42
        gate._weixin_dll_module.return_value = (100, 20, 'test.dll')
        gate._qaccessible_candidate_rvas.return_value = [-1, 3, 20, 21]
        gate._read_process_byte.return_value = 2
        self._patch('kernel32', Mock())
        self._patch('os', Mock())
        self._patch('_GATE_RVAS', {})
        module = SimpleNamespace(AccessibilityGate=gate)
        with patch.dict(sys.modules, {'wechatauto.accessibility': module}):
            self.assertFalse(self.z._gate_pulse(123, expected_pid=43))
            gate._weixin_dll_module.assert_not_called()
            for mtime in (1, 1, 2):
                self.z.os.stat.return_value.st_mtime_ns = mtime
                self.z._gate_pulse(123, expected_pid=42)
        self.assertEqual(gate._qaccessible_candidate_rvas.call_count, 2)
        self.assertEqual(gate._read_process_byte.call_count, 3)
        gate._write_process_byte.assert_not_called()
        kernel = self.z.kernel32
        self.assertIs(kernel.OpenProcess.restype, self.z.wintypes.HANDLE)
        w = self.z.wintypes
        self.assertEqual(kernel.OpenProcess.argtypes, [w.DWORD, w.BOOL, w.DWORD])
        self.assertEqual(kernel.CloseHandle.argtypes, [self.z.wintypes.HANDLE])

    def test_typing_stops_when_live_read_exceeds_deadline(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        initial = dict(chat='A', nodes=[1]*30, edit=Mock(), value='', send_xy=(1, 2))
        self._patch('_ensure_tree', Mock(return_value=initial))
        self._patch('read_ui', Mock(return_value=initial))
        clock = Mock()
        clock.monotonic.return_value = 0
        self._patch('time', clock)
        sender = self.z.WeChatSender(123)
        sender._post = Mock()
        self._patch('WeChatSender', lambda _: sender)

        def live_read(hwnd, **kwargs):
            if sender._post.call_count == 11:  # SETFOCUS + 首批 10 个字符
                clock.monotonic.return_value = 6
            return initial

        self._patch('_read_ui_live', Mock(side_effect=live_read))
        result = self.z.send('abcdefghijkl', 'A', hwnd=123, char_mode='utf16', allow_switch=False,
                             expected_pid=42, max_typing_seconds=5)
        self.assertEqual(result, (False, 'blocked:expired'))
        self.assertEqual(self.z._read_ui_live.call_args_list[0].kwargs['deadline'], 5)
        chars = [c.args[1] for c in sender._post.call_args_list if c.args[0] == self.z.WM_CHAR]
        self.assertEqual(chars, list(map(ord, 'abcdefghij')))

    def test_recovery_wait_stops_at_deadline(self):
        clock = Mock()
        clock.monotonic.return_value = 0
        clock.sleep.side_effect = lambda seconds: setattr(clock.monotonic, 'return_value', seconds)
        self._patch('time', clock)
        self._patch('read_ui', Mock(return_value=dict(edit=None, nodes=[])))
        self._patch('_gate_pulse', Mock(return_value=True))
        self.z._read_ui_live(123, expected_pid=42, deadline=0.1)
        self.z._gate_pulse.assert_called_once_with(123, expected_pid=42)
        clock.sleep.assert_called_once_with(0.1)

    def test_send_recovers_collapsed_tree_after_typing_and_before_click(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock(time=Mock(side_effect=range(10))))
        initial = dict(chat='A', nodes=[1]*169, edit=Mock(), value='', send_xy=(1, 2))
        collapsed = dict(nodes=[], edit=None, chat=None, value=None, send_xy=None)
        typed = dict(initial, edit=Mock(), value='晚安')
        ready = dict(typed, edit=Mock(), send_xy=(3, 4))
        state = initial.copy()
        self._patch('read_ui', lambda _: state.copy())
        self._patch('_ensure_tree', Mock(return_value=initial))
        self._patch('_clear_input', Mock())
        sender = Mock()
        self._patch('WeChatSender', lambda _: sender)

        def type_text(text, **kwargs):
            state.update(collapsed)
            return True, []

        recovered = iter([typed, ready])

        def pulse(hwnd, expected_pid=None):
            state.update(next(recovered))
            return True

        before_click = Mock(side_effect=lambda: state.update(collapsed))

        self._patch('_gate_pulse', Mock(side_effect=pulse))
        sender.type_text.side_effect = type_text
        sender.click_screen.side_effect = lambda *xy: state.update(value='')
        client = Mock()
        compare = client.instance.return_value.IUIAutomation.CompareElements
        compare.return_value = True
        with patch.dict(sys.modules, {'uiautomation.uiautomation': SimpleNamespace(_AutomationClient=client)}):
            result = self.z.send('晚安', 'A', hwnd=123, char_mode='utf16', allow_switch=False,
                                 unhide=False, before_click=before_click)
        self.assertEqual(result, (True, 'sent'))
        before_click.assert_called_once_with()
        self.assertEqual(self.z._gate_pulse.call_count, 2)
        compare.assert_any_call(initial['edit'].Element, typed['edit'].Element)
        compare.assert_any_call(initial['edit'].Element, ready['edit'].Element)
        sender.click_screen.assert_called_once_with(3, 4)
        self.z._clear_input.assert_not_called()

    def test_send_stops_if_authorization_revoked_during_pre_click_recovery(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock())
        initial = dict(chat='A', nodes=[1]*30, edit=Mock(), value='', send_xy=(1, 2))
        draft = dict(initial, value='晚安')
        collapsed = dict(nodes=[], edit=None)
        self._patch('_ensure_tree', Mock(return_value=initial))
        self._patch('read_ui', Mock(side_effect=[initial, initial, draft, collapsed, draft]))
        self._patch('_gate_pulse', Mock(return_value=True))
        self._patch('_clear_input', Mock())
        sender = Mock()
        sender.type_text.return_value = (True, [])
        self._patch('WeChatSender', lambda _: sender)
        before_click = Mock(return_value=None)
        result = self.z.send('晚安', 'A', hwnd=123, char_mode='utf16', allow_switch=False,
                             expected_pid=42, before_click=before_click,
                             authorization_error=lambda: 'stopped' if self.z._gate_pulse.called else None)
        self.assertEqual(result, (False, 'stopped'))
        before_click.assert_called_once_with()
        self.z._gate_pulse.assert_called_once_with(123, expected_pid=42)
        self.z._clear_input.assert_called_once_with(123, initial, '晚安', log=self.z._noop, expected_pid=42)
        sender.click_screen.assert_not_called()

    def test_send_stops_if_collapsed_tree_does_not_recover(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        initial = dict(chat='A', nodes=[1]*30, edit=Mock(), value='', send_xy=(1, 2))
        collapsed = dict(nodes=[], edit=None, chat=None, value=None, send_xy=None)
        self._patch('_ensure_tree', Mock(return_value=initial))
        self._patch('_clear_input', Mock())
        sender = Mock()
        sender.type_text.return_value = (True, [])
        self._patch('WeChatSender', lambda _: sender)
        self._patch('read_ui', lambda _: collapsed if sender.type_text.called else initial)
        for pulsed in (False, True):
            with self.subTest(pulsed=pulsed):
                sender.reset_mock()
                self._patch('time', Mock())
                self._patch('_gate_pulse', Mock(return_value=pulsed))
                mark = Mock()
                result = self.z.send('晚安', 'A', hwnd=123, char_mode='utf16', allow_switch=False, mark=mark)
                self.assertEqual(result, (False, 'chat_mismatch'))
                mark.assert_any_call('sameInputFail:edit-missing')
                self.assertEqual(self.z._gate_pulse.call_count, 2)
                waits = [c for c in self.z.time.sleep.call_args_list if c.args == (0.2,)]
                self.assertEqual(len(waits), 12 if pulsed else 0)
                sender.click_screen.assert_not_called()
                self.z._clear_input.assert_not_called()

    def test_pre_click_retries_only_transient_input_reads_once(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        initial = dict(chat='A', nodes=[1]*30, edit=Mock(), value='', send_xy=(1, 2))
        draft = dict(initial, value='晚安')
        missing = dict(draft, edit=None)
        self._patch('_ensure_tree', Mock(return_value=initial))
        self._patch('_clear_input', Mock())
        for reads, failure in [
            ([dict(draft, send_xy=(3, 4))], None),
            ([missing, dict(draft, send_xy=(3, 4))], None),
            ([dict(draft, chat=None), dict(draft, send_xy=(3, 4))], None),
            ([dict(draft, value=None), dict(draft, chat='B')], 'chat-name-changed'),
            ([missing, missing], 'edit-missing'),
            ([dict(draft, chat='B')], 'chat-name-changed'),
        ]:
            with self.subTest(failure=failure):
                self._patch('time', Mock())
                sender = Mock()
                sender.type_text.return_value = (True, [])
                self._patch('WeChatSender', lambda _: sender)
                read = Mock(side_effect=[initial, initial, draft, *reads])
                self._patch('read_ui', read)
                before_click = Mock(return_value=None)

                mark, log = Mock(), Mock()
                result = self.z.send('晚安', 'A', hwnd=123, char_mode='utf16', allow_switch=False,
                                     before_click=before_click, verify=False, mark=mark, log=log)
                before_click.assert_called_once_with()
                self.assertEqual(read.call_count, 3 + len(reads))
                self.assertEqual(sum(c.args == (0.15,) for c in self.z.time.sleep.call_args_list), len(reads) - 1)
                if failure:
                    self.assertEqual(result, (False, 'chat_mismatch'))
                    mark.assert_any_call('sameInputFail:' + failure)
                    log.assert_any_call('后台通道：会话核对未通过（%s）' % failure)
                    sender.click_screen.assert_not_called()
                else:
                    self.assertEqual(result, (True, 'sent'))
                    sender.click_screen.assert_called_once_with(3, 4)
                self.z._clear_input.assert_not_called()

    def test_probe_prefers_mode_that_round_trips(self):
        calls = []
        values = {'utf16': '羽', 'gbk': 'Óð'}
        current = {'mode': None}

        class _Sender:
            def type_text(self, text, char_gap=0.05, mode='gbk'):
                current['mode'] = mode
                calls.append(mode)
                return True, []

        def fake_read(_hwnd):
            return {'nodes': [1] * 30, 'edit': object(), 'chat': '测试群',
                    'value': values.get(current['mode'], '')}

        self._patch('WeChatSender', lambda hwnd: _Sender())
        self._patch('read_ui', fake_read)
        self._patch('_is_blank', lambda v: isinstance(v, str) and v.strip() == '')
        self._patch('_clear_input', Mock(return_value=''))

        mode = self.z.probe_char_mode(1234)
        self.assertEqual(mode, 'utf16')
        self.assertEqual(calls, ['utf16'])

    def test_cleanup_rechecks_after_obtaining_pattern(self):
        edit = Mock()
        initial = dict(chat='A', edit=edit, value='')
        state = dict(initial, value='本次正文')
        pattern = Mock()

        def get_pattern():
            state.update(value='用户新草稿')
            return pattern

        edit.GetValuePattern.side_effect = get_pattern
        self._patch('read_ui', lambda _: state.copy())
        self.assertIsNone(self.z._clear_input(123, initial, '本次正文'))
        pattern.SetValue.assert_not_called()

    def test_guarded_send_and_probe(self):
        from contextlib import nullcontext
        z = self.z
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock(time=Mock(side_effect=range(100))))
        for case in ('duplicate', 'gbk', 'switch', 'rewrite', 'replace', 'unreadable', 'handle',
                     'probe_switch', 'probe_rewrite', 'probe_replace', 'probe_ok', 'residue', 'retyped',
                     'during_check', 'new_duplicate', 'after_typing', 'callback_mismatch'):
            with self.subTest(case=case):
                original, replacement = Mock(spec=['GetValuePattern']), Mock(spec=['GetValuePattern'])
                state = dict(chat='A', nodes=[1]*30, value='', edit=original, send_xy=(1, 2), rows=[('A', None)])
                if case == 'duplicate':
                    state['rows'].append(('A（2）', None))
                after_click = iter(('晚安', '', '晚安'))

                def read(*a, **kw):
                    if case == 'retyped' and window.click_screen.called:
                        state['value'] = next(after_click, '晚安')
                    return state.copy()
                self._patch('read_ui', read)
                self._patch('_ensure_tree', read)
                window = Mock(hwnd=123)
                self._patch('WeChatSender', lambda _: window)
                clear = original.GetValuePattern.return_value.SetValue
                clear.side_effect = lambda value: state.update(value=value)

                def change():
                    if case.endswith('switch'):
                        state.update(chat='B', value='另一份草稿')
                    elif case.endswith('rewrite'):
                        state['value'] += '用户续写'
                    elif case.endswith('replace'):
                        state.update(edit=replacement)
                    elif case == 'unreadable':
                        state.update(value=None)
                    elif case == 'handle':
                        state.update(hwnd=456)

                def type_text(text, **kwargs):
                    window.focus_sent = True
                    state.update(value=text)
                    if case == 'after_typing':
                        state.update(chat='B')
                    if case.startswith('probe'):
                        change()
                    return True, []

                def check():
                    if case == 'callback_mismatch':
                        return 'chat_mismatch'
                    if case == 'during_check':
                        state.update(value='新草稿')
                    if case == 'new_duplicate':
                        state['rows'].append(('A', None))

                window.type_text.side_effect = type_text
                window.click_screen.side_effect = lambda *xy: change()
                if case.startswith('probe'):
                    self.assertEqual(z.probe_char_mode(123), 'utf16' if case == 'probe_ok' else None)
                else:
                    if case == 'duplicate':
                        self.assertFalse(z.open_chat(window, 'A'))
                    mark = Mock()
                    result = z.send('晚安🌙', 'A', hwnd=123, before_click=check, mark=mark,
                                    char_mode='gbk' if case == 'gbk' else 'utf16')
                    if case == 'after_typing':
                        mark.assert_any_call('sameInputFail:chat-name-changed')
                    if case in ('duplicate', 'gbk', 'during_check', 'new_duplicate', 'after_typing', 'callback_mismatch'):
                        self.assertFalse(result[0])
                        window.click_screen.assert_not_called()
                    else:
                        window.click_screen.assert_called_once()
                    if case in ('duplicate', 'gbk'):
                        window.type_text.assert_not_called()
                    if case == 'gbk':
                        self.assertEqual(result[1], 'gbk_unsupported')
                if case in ('residue', 'retyped'):
                    self.assertEqual(result, (False, 'residue_left'))
                    window.end_input.assert_called_once_with()
                if case.startswith('probe'):
                    self.assertEqual(window.end_input.called, case in ('probe_ok', 'probe_rewrite'))
                if case == 'probe_ok':
                    clear.assert_called_once_with('')
                else:
                    clear.assert_not_called()
                replacement.GetValuePattern.return_value.SetValue.assert_not_called()
                window._post.assert_not_called()

    def test_utf16_filters_non_bmp_and_posts_pairs_without_gap(self):
        z = self.z
        self.assertEqual(z.strip_non_bmp('A🫠中，☀️(≧▽≦)𠀀'), 'A中，☀️(≧▽≦)')
        events = []
        sender = z.WeChatSender(123)
        sender._post = lambda msg, unit, flags: events.append(unit) if msg == z.WM_CHAR else None
        self._patch('time', Mock(sleep=events.append))
        units = z.encode_utf16('鲸🫠!')
        self.assertEqual(sender.type_text('🫠', mode='gbk'), (False, ['🫠']))
        self.assertTrue(sender.type_units(units, char_gap=0.02))
        self.assertEqual(events, [0.1, units[0], 0.02, units[1], units[2], 0.02, units[3], 0.02])

    def test_utf16_send_sanitizes_and_clears_only_own_residual(self):
        from contextlib import nullcontext
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock())
        state = dict(chat='A', edit=Mock(), nodes=[1]*30, value='', send_xy=(1, 2))
        read = lambda *args, **kwargs: state.copy()
        self._patch('read_ui', read)
        self._patch('_ensure_tree', read)
        sender = Mock()
        self._patch('WeChatSender', lambda _: sender)
        send = lambda text: self.z.send(text, hwnd=123, char_mode='utf16')
        self.assertEqual(send(' 🫠\n'), (False, 'empty_after_sanitize'))
        state.update(value='晚')
        self.assertEqual(send('晚安'), (False, 'input_not_empty'))
        for tiny in ('ok', 'k'):
            self.assertFalse(self.z._is_own_residual(tiny, 'look here'))
        self.assertTrue(self.z._is_own_residual('lo', 'look here'))
        self.assertFalse(self.z._is_own_residual('好', '好的，我明天下午会去的'))
        self.assertTrue(self.z._is_own_residual('好', '好'))
        sender.type_text.assert_not_called()
        clear = state['edit'].GetValuePattern.return_value.SetValue
        clear.assert_not_called()
        clear.side_effect = lambda value: state.update(value=value)
        def type_text(text, **kwargs):
            state.update(value=draft)
            return True, []

        sender.type_text.side_effect = type_text
        for draft in ('晚 \r\n呀', '晚安用户', '安晚', '晚晚', '\n'):
            with self.subTest(draft=draft):
                state.update(value='')
                self.assertEqual(send('晚🫠安呀'), (False, 'draft_mismatch'))
                self.assertEqual(sender.type_text.call_args.args[0], '晚安呀')
                self.assertEqual(state['value'], '' if draft == '晚 \r\n呀' else draft)
        clear.assert_called_once_with('')
        sender.click_screen.assert_not_called()

    def test_probe_known_truncation_only(self):
        self._patch('time', Mock())
        for value in ('½', '�', '½\r\n', '�\n', '我的草稿'):
            state = dict(chat='A', edit=Mock(), value='')
            sender = Mock()
            sender.type_text.side_effect = lambda text, **kw: state.update(
                value=value if kw['mode'] == 'utf16' else text)
            clear = state['edit'].GetValuePattern.return_value.SetValue
            clear.side_effect = lambda text: state.update(value=text)
            self._patch('WeChatSender', lambda _: sender)
            self._patch('read_ui', lambda _: state.copy())
            known = value != '我的草稿'
            self.assertEqual(self.z.probe_char_mode(123), 'gbk' if known else None)
            self.assertEqual(clear.call_count, 2 if known else 0)
            self.assertEqual(sender.type_text.call_count, 2 if known else 1)

    def test_foreground_restore_only_after_weixin_activation(self):
        self._patch('kernel32', Mock())
        for fg in (22, 33):
            api = Mock()
            api.GetForegroundWindow.return_value = fg
            self._patch('user32', api)
            self.z._restore_foreground(11, only_if_hwnd=33)
            for method in (api.BringWindowToTop, api.SetForegroundWindow, api.AttachThreadInput):
                self.assertEqual(method.called, fg == 33)

    def test_typing_checkpoints_and_lease(self):
        from contextlib import nullcontext
        z = self.z
        sender = z.WeChatSender(123)
        self._patch('WeChatSender', lambda _: sender)
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock(monotonic=lambda: 0))
        for case, reason in [('chat', 'chat_mismatch'), ('edit', 'chat_mismatch'),
                             ('stop', 'stopped'), ('short', 'blocked:expired')]:
            state = dict(chat='A', edit=Mock(), nodes=[1]*30, value='', send_xy=(1, 2))
            read = lambda *a, **kw: state.copy()
            self._patch('read_ui', read)
            self._patch('_ensure_tree', read)
            posted = []
            sender.end_input = Mock()
            clear = state['edit'].GetValuePattern.return_value.SetValue
            clear.side_effect = lambda value: state.update(value=value)

            def post(msg, unit, flags):
                if msg == z.WM_CHAR:
                    posted.append(unit)
                    state['value'] += chr(unit)
                    if len(posted) == 10:
                        if case == 'chat':
                            state['chat'] = 'B'
                        if case == 'edit':
                            state['edit'] = Mock()

            sender._post = post
            sender.click_screen = Mock()
            mark = Mock()
            result = z.send('a'*1800, 'A', hwnd=123, char_mode='gbk' if case == 'stop' else 'utf16',
                            authorization_error=lambda: 'stopped' if case == 'stop' and len(posted) >= 10 else None,
                            max_typing_seconds=3 if case == 'short' else 30, mark=mark)
            if case == 'chat':
                mark.assert_any_call('sameInputFail:chat-name-changed')
            self.assertEqual(result, (False, reason))
            self.assertEqual(clear.called, case == 'stop')
            self.assertEqual(sender.end_input.called, case == 'stop')
            self.assertEqual(len(posted), 0 if case == 'short' else 10)
            sender.click_screen.assert_not_called()
        self.assertIn((27.5 / 1800,), [c.args for c in z.time.sleep.call_args_list])

    def test_abort_cleans_only_posted_characters_and_releases_only_posted_focus(self):
        from contextlib import nullcontext
        z = self.z
        self._patch('_WriteGuard', nullcontext)
        self._patch('time', Mock())
        factory = z.WeChatSender
        text = '好的，我明天下午会去的'
        for case in ('before_focus', 'after_focus', 'first_post_error', 'partial', 'longer', 'gbk'):
            with self.subTest(case=case):
                sender = factory(123)
                sender.end_input = Mock()
                sender.click_screen = Mock()
                self._patch('WeChatSender', lambda _: sender)
                state = dict(chat='A', edit=Mock(), nodes=[1]*30, value='', send_xy=(1, 2))
                read = lambda *a, **kw: state.copy()
                self._patch('read_ui', read)
                self._patch('_ensure_tree', read)
                clear = state['edit'].GetValuePattern.return_value.SetValue
                calls = 0

                def authorize():
                    nonlocal calls
                    calls += 1
                    if (case == 'before_focus' and calls == 2) or (case == 'after_focus' and sender.focus_sent):
                        state['value'] = '好的'
                        return 'stopped'
                    if sender.posted_units == 10:
                        state['value'] = text[:5] if case == 'gbk' else text
                        return 'stopped'

                def post(msg, unit, flags):
                    if msg == z.WM_CHAR and (case == 'first_post_error' or case == 'partial' and sender.posted_units == 2):
                        state['value'] = '好的'
                        raise RuntimeError('post failed')

                sender._post = post
                result = z.send(text, hwnd=123, char_mode='gbk' if case == 'gbk' else 'utf16',
                                authorization_error=authorize)
                reason = 'pre_click_error' if case in ('partial', 'first_post_error') else 'stopped'
                self.assertEqual(result, (False, reason))
                self.assertEqual(clear.called, case in ('partial', 'gbk'))
                self.assertEqual(sender.end_input.called, case != 'before_focus')
                sender.click_screen.assert_not_called()

    def test_mutex_release_preserves_pointer_width(self):
        api = Mock()
        api.CreateMutexW.return_value = 2**33 + 1
        api.WaitForSingleObject.return_value = 0
        self._patch('kernel32', api)
        self.z._release_named_mutex(self.z._acquire_named_mutex())
        for fn in (api.ReleaseMutex, api.CloseHandle):
            self.assertEqual(fn.argtypes, [self.z.wintypes.HANDLE])
            fn.assert_called_once_with(2**33 + 1)

    def test_cache_skips_second_probe(self):
        pid = [42]
        self._patch('_window_pid', lambda *_: pid[0])
        probed = []

        def fake_probe(hwnd, log=None, **kwargs):
            probed.append(hwnd)
            return 'utf16'

        self._patch('probe_char_mode', fake_probe)
        self.assertEqual(self.z.detect_char_mode_cached(1234), 'utf16')
        self.assertEqual(self.z.detect_char_mode_cached(1234), 'utf16')
        self.assertEqual(len(probed), 1)
        pid[0] += 1
        self.z.detect_char_mode_cached(1234)
        self.assertEqual(len(probed), 2)

    def test_unreadable_probe_is_not_cached_or_guessed_from_version(self):
        self._patch('WeChatSender', lambda hwnd: object())
        self._patch('read_ui', lambda hwnd: {'chat': '测试群', 'value': None})
        self._patch('detect_char_mode', lambda hwnd: 'gbk')
        self.assertIsNone(self.z.detect_char_mode_cached(1234))
        self.assertIsNone(self.z._MODE_CONFIRMED)

    def test_send_rejects_gbk_mojibake_before_click_and_discards_cache(self):
        from contextlib import nullcontext
        text = '装好了。'
        clicks = []
        cleared = []
        draft = {'value': ''}

        def read_ui(hwnd):
            return dict(nodes=[1] * 30, edit=object(), chat='测试群', value=draft['value'], send_xy=(1, 2))

        class Sender:
            def type_text(self, text, **kwargs):
                draft['value'] = text.encode('gbk').decode('latin-1') + '\r\n' if kwargs['mode'] == 'gbk' else text
                return True, []

            def click_screen(self, *xy):
                clicks.append(xy)
                draft['value'] = ''

            def end_input(self):
                pass

        self._patch('WeChatSender', lambda hwnd: Sender())
        self._patch('read_ui', read_ui)
        self._patch('_ensure_tree', lambda hwnd, **kwargs: read_ui(hwnd))
        self._patch('_clear_input', lambda *args, **kwargs: cleared.append(draft.pop('value')) or draft.setdefault('value', ''))
        self._patch('_WriteGuard', nullcontext)
        self._patch('open_chat', lambda *args, **kwargs: True)
        self._patch('_window_pid', lambda *_: 42)
        self.z._MODE_CONFIRMED = ((1234, 42), 'gbk')
        self.assertEqual(self.z.send(text, chat='测试群', hwnd=1234), (False, 'draft_mismatch'))
        self.assertEqual(clicks, [])
        self.assertEqual(cleared, [text.encode('gbk').decode('latin-1') + '\r\n'])
        self.assertIsNone(self.z._MODE_CONFIRMED)
        self._patch('probe_char_mode', lambda *args, **kwargs: 'utf16')
        stages = []
        self.assertEqual(self.z.send(text, chat='测试群', hwnd=1234, mark=stages.append), (True, 'sent'))
        self.assertEqual(stages, ['inputReady', 'typingStarted', 'typingFinished', 'draftVerified', 'clickPosted'])
        self.assertEqual(clicks, [(1, 2)])

    def test_send_defers_before_switching_when_foreground_wechat_has_draft(self):
        from contextlib import nullcontext
        switched = []
        info = dict(nodes=[1] * 30, edit=object(), chat='好友A', value='我正在打字', send_xy=(1, 2), rows=[('好友A', (1, 1)), ('群B', (1, 2))])
        self._patch('_ensure_tree', lambda hwnd, **kwargs: info)
        self._patch('open_chat', lambda *args, **kwargs: switched.append(args) or True)
        self._patch('_WriteGuard', nullcontext)
        fake_user32 = Mock()
        fake_user32.IsIconic.return_value = 0
        fake_user32.GetForegroundWindow.return_value = 1234
        self._patch('user32', fake_user32)
        self.assertEqual(self.z.send('你好', chat='群B', hwnd=1234, allow_switch=True), (False, 'input_not_empty'))
        self.assertEqual(switched, [])

    def test_send_survives_transient_edit_missing_compare_error_and_slow_draft_echo(self):
        from contextlib import nullcontext
        clicks = []
        edit = object()
        state = {'draft': ''}
        # Sequence of _read_ui_live calls:
        # 1) before typing (edit-missing once) -> retry succeeds
        # 2) check_continue during typing (compare-error once) -> retry succeeds
        # 3) post-typing draft check: partial prefix -> second read completes full text
        # 4) before_click check -> full text
        # 5) post-click verify -> blank, blank
        read_seq = iter([
            dict(nodes=[1] * 30, edit=None, chat='测试群', value=None, send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你', send_xy=(1, 2), force_compare_error=True),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你好世', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你好世界', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你好世界', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
        ])

        orig_reason = self.z._same_input_reason
        def patched_reason(hwnd, initial, current, *, clearing=False):
            if current.get('force_compare_error'):
                return 'compare-error'
            return orig_reason(hwnd, initial, current, clearing=clearing)

        class Sender:
            focus_sent = True
            posted_units = 4
            def type_text(self, text, **kwargs):
                chk = kwargs.get('check_continue')
                if chk:
                    self.abort = chk()
                state['draft'] = text
                return True, []
            def click_screen(self, *xy):
                clicks.append(xy)
                state['draft'] = ''
            def end_input(self):
                pass

        fake_user32 = Mock()
        fake_user32.IsIconic.return_value = 0
        fake_user32.IsWindow.return_value = 1
        fake_user32.GetForegroundWindow.return_value = 9999
        self._patch('user32', fake_user32)
        self._patch('WeChatSender', lambda hwnd: Sender())
        self._patch('_ensure_tree', lambda hwnd, **kwargs: dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)))
        self._patch('_read_ui_live', lambda *args, **kwargs: next(read_seq))
        self._patch('_same_input_reason', patched_reason)
        self._patch('_WriteGuard', nullcontext)
        self._patch('_window_pid', lambda *_: 42)
        self._patch('_restore_foreground', lambda *a, **k: True)
        self._patch('_sink_behind', lambda *a, **k: True)
        self._patch('open_chat', lambda *a, **k: True)
        self.z._MODE_CONFIRMED = ((1234, 42), 'utf16')
        with patch.object(self.z.time, 'sleep', lambda *_: None):
            self.assertEqual(self.z.send('你好世界', chat='测试群', hwnd=1234), (True, 'sent'))
        self.assertEqual(clicks, [(1, 2)])

    def test_open_chat_sinks_wechat_behind_restore_target_and_prepare_waits_for_draft_clear(self):
        from yuyu_transport.windows_uia import ZeroFocusUI, UIBlocked
        # 1) open_chat restores foreground AND sinks WeChat behind restore_to
        sunk = []
        restored = []
        class Rect:
            left, top, right, bottom = 10, 20, 200, 60
        row_ctrl = SimpleNamespace(BoundingRectangle=Rect())
        reads = iter([
            dict(nodes=[1] * 30, edit=object(), chat='旧聊天', value='', rows=[('好友A', row_ctrl)]),
            dict(nodes=[1] * 30, edit=object(), chat='好友A', value='', rows=[('好友A', row_ctrl)]),
        ])
        self._patch('read_ui', lambda hwnd: next(reads))
        self._patch('_restore_foreground', lambda h, **kw: restored.append((h, kw.get('only_if_hwnd'))) or True)
        self._patch('_sink_behind', lambda h, behind=0: sunk.append((h, behind)) or True)
        self._patch('time', Mock(sleep=lambda *_: None, time=lambda: 100.0))
        fake_sender = SimpleNamespace(hwnd=1234, click_screen=lambda x, y: None)
        self.assertTrue(self.z.open_chat(fake_sender, ['好友A'], restore_to=9999, exact=True))
        self.assertEqual(restored, [(9999, 1234)])
        self.assertEqual(sunk, [(1234, 9999)])

        # 2) ZeroFocusUI._wait_draft_clear passes if cleared within 3 checks, raises otherwise
        ui = ZeroFocusUI()
        ui.DRAFT_WAIT_INTERVAL = 0
        peer = {'displayName': '好友A'}
        seq = iter([
            dict(chat='好友A', edit=object(), value='还在打字', rows=[('好友A', None)]),
            dict(chat='好友A', edit=object(), value='\n', rows=[('好友A', None)]),
        ])
        fake_zero = {
            'read_ui': lambda hwnd: next(seq),
            '_chat_is_target': self.z._chat_is_target,
            '_is_blank': self.z._is_blank,
        }
        cleared = ui._wait_draft_clear(fake_zero, 1234, peer, dict(chat='好友A', edit=object(), value='还在打字', rows=[('好友A', None)]))
        self.assertEqual(cleared['value'], '\n')

        always_busy = {
            'read_ui': lambda hwnd: dict(chat='好友A', edit=object(), value='草稿还在', rows=[('好友A', None)]),
            '_chat_is_target': self.z._chat_is_target,
            '_is_blank': self.z._is_blank,
        }
        with self.assertRaises(UIBlocked) as caught:
            ui._wait_draft_clear(always_busy, 1234, peer, dict(chat='好友A', edit=object(), value='草稿还在', rows=[('好友A', None)]))
        self.assertEqual(str(caught.exception), 'draft is not known empty')

    def test_sink_behind_skips_topmost_and_focus_guard_restores_or_yields(self):
        # 1) _sink_behind 遇到 WS_EX_TOPMOST 置顶窗口必须回落到 HWND_BOTTOM，避免把微信顶到普通窗口最上层
        calls = []
        fake_user32 = SimpleNamespace(
            IsWindow=lambda h: h in (1234, 8888, 9999),
            GetWindowLongW=lambda h, idx: self.z.WS_EX_TOPMOST if h == 8888 else 0,
            SetWindowPos=lambda h, after, x, y, cx, cy, flags: calls.append((h, after, flags)) or 1,
        )
        self._patch('user32', fake_user32)
        self.assertTrue(self.z._sink_behind(1234, 8888))
        self.assertEqual(calls[-1][1], self.z.HWND_BOTTOM)
        self.assertTrue(self.z._sink_behind(1234, 9999))
        self.assertEqual(calls[-1][1], 9999)

        # 2) FocusGuard._check_once：微信无用户操作抢前台 -> 自动归还原前台并压底
        restored = []
        sunk = []
        state = {'fg': 1234, 'input_age': 5000, 'cursor_root': (9999, 'Chrome_WidgetWin_1')}
        fg_user32 = SimpleNamespace(
            GetForegroundWindow=lambda: state['fg'],
            IsWindow=lambda h: h in (1234, 9999),
            GetWindowLongW=lambda h, idx: 0,
            GetWindow=lambda h, cmd: 0,
        )
        self._patch('user32', fg_user32)
        self._patch('_last_input_age_ms', lambda: state['input_age'])
        self._patch('_cursor_root_window', lambda: state['cursor_root'])
        self._patch('_restore_foreground', lambda h, **kw: restored.append((h, kw.get('only_if_hwnd'))) or True)
        self._patch('_sink_behind', lambda h, behind=0: sunk.append((h, behind)) or True)
        guard = self.z.FocusGuard(1234, user_fg=9999, z_anchor=9999)
        self.assertTrue(guard._check_once())
        self.assertEqual(restored, [(9999, 1234)])
        self.assertEqual(sunk, [(1234, 9999)])

        # 3) 用户近期真实键鼠点微信 -> 立刻让权，不再抢回
        state['input_age'] = 80
        state['cursor_root'] = (1234, 'mmui::MainWindow')
        self.assertFalse(guard._check_once())
        self.assertTrue(guard.yielded)

    def test_zero_focus_ui_clears_own_residual_in_background_but_protects_user_draft(self):
        from yuyu_transport.windows_uia import ZeroFocusUI, UIBlocked
        ui = ZeroFocusUI()
        ui.DRAFT_WAIT_INTERVAL = 0
        peer = {'chatId': 'wx-a', 'displayName': '好友A'}
        ui._remember_sent_text(peer, '刚才发了一半的消息')
        cleared = []
        edit = object()
        fake_u32 = SimpleNamespace(GetForegroundWindow=lambda: 9999)
        fake_zero = {
            'user32': fake_u32,
            'read_ui': lambda hwnd: dict(chat='好友A', edit=edit, value='', rows=[('好友A', None)]),
            '_chat_is_target': self.z._chat_is_target,
            '_is_blank': self.z._is_blank,
            '_is_own_residual': self.z._is_own_residual,
            '_clear_input': lambda hwnd, initial, expected, **kw: cleared.append(expected) or '',
        }
        info = ui._wait_draft_clear(fake_zero, 1234, peer, dict(chat='好友A', edit=edit, value='刚才发了一半', rows=[('好友A', None)]))
        self.assertEqual(cleared, ['刚才发了一半'])
        self.assertEqual(info['value'], '')

        # 微信在前台时，即使是匹配自有文本也不自动清空
        ui._remember_sent_text(peer, '刚才发了一半的消息')
        fake_zero_fg = dict(
            fake_zero,
            user32=SimpleNamespace(GetForegroundWindow=lambda: 1234),
            read_ui=lambda hwnd: dict(chat='好友A', edit=edit, value='刚才发了一半', rows=[('好友A', None)]),
        )
        with self.assertRaises(UIBlocked):
            ui._wait_draft_clear(fake_zero_fg, 1234, peer, dict(chat='好友A', edit=edit, value='刚才发了一半', rows=[('好友A', None)]))

        # 严苛判据：2字常见短前缀绝不误清用户草稿；高覆盖率（>=6字且>=75%）才允许自清
        self.assertFalse(self.z._is_strict_own_residual('好的', '好的，我待会儿帮你看看'))
        self.assertTrue(self.z._is_strict_own_residual('好的，我待会儿帮你', '好的，我待会儿帮你看看'))
        self.assertTrue(self.z._is_strict_own_residual('收到啦', '收到啦'))

    def test_p0_p1_p2_focus_guard_lifecycle_yield_and_foreground_other_chat_draft(self):
        from yuyu_transport.windows_uia import ZeroFocusUI, UIBlocked
        # 1) P0：已自然退出的 _tail_guard（is_running=False）绝不得把历史 Chrome 继承给正在前台看微信的用户
        ui = ZeroFocusUI.__new__(ZeroFocusUI)
        dead_tail = SimpleNamespace(is_running=False, active=True, yielded=False, user_fg=9999, z_anchor=9999, stop=Mock())
        ui._tail_guard = dead_tail
        fake_u32 = SimpleNamespace(GetForegroundWindow=lambda: 1234, IsWindow=lambda h: h in (1234, 9999))
        started = []
        class FakeGuard:
            def __init__(self, hwnd, **kw):
                self.hwnd = hwnd
                self.kw = kw
            def start(self):
                started.append((self.hwnd, self.kw))
                return self
        fake_zero = {
            'user32': fake_u32,
            'capture_window_guard_state': lambda h: {'hwnd': h, 'user_fg': 0, 'z_anchor': 0},
            'FocusGuard': FakeGuard,
        }
        state = ui._start_focus_guard(fake_zero, 1234)
        self.assertEqual(state['user_fg'], 0)
        self.assertEqual(started, [])
        dead_tail.stop.assert_called_once_with(tail=0.0)

        # 仍在尾随运行中（is_running=True）的 _tail_guard 才允许接力
        live_tail = SimpleNamespace(is_running=True, active=True, yielded=False, user_fg=9999, z_anchor=8888, stop=Mock())
        ui._tail_guard = live_tail
        state2 = ui._start_focus_guard(fake_zero, 1234)
        self.assertEqual(state2['user_fg'], 9999)
        self.assertEqual(len(started), 1)

        # 2) P1-3：前台微信正在给好友 B 打草稿时，prepare_private 准备切好友 A 必须立刻避让，绝不点 open_chat
        switched = []
        ui2 = ZeroFocusUI.__new__(ZeroFocusUI)
        ui2._account_window = lambda: SimpleNamespace(NativeWindowHandle=1234, ProcessId=42)
        ui2._zero = {
            'user32': SimpleNamespace(GetForegroundWindow=lambda: 1234, IsWindow=lambda h: h == 1234),
            'capture_window_guard_state': lambda h: {'hwnd': h, 'user_fg': 0, 'z_anchor': 0},
            'MIN_NODES': 20,
            '_ensure_tree': lambda h, **kw: dict(nodes=[1] * 30, edit=object(), chat='好友B', value='正在打字', rows=[('好友A', None), ('好友B', None)]),
            'read_ui': lambda h: dict(nodes=[1] * 30, edit=object(), chat='好友B', value='正在打字', rows=[('好友A', None), ('好友B', None)]),
            '_chat_is_target': self.z._chat_is_target,
            '_is_blank': self.z._is_blank,
            'WeChatSender': lambda h: SimpleNamespace(hwnd=h),
            'open_chat': lambda *a, **kw: switched.append(a) or True,
        }
        with self.assertRaises(UIBlocked) as caught:
            ui2.prepare_private('acc', {'chatType': 'private', 'displayName': '好友A'}, 'background-only')
        self.assertEqual(str(caught.exception), 'draft is not known empty')
        self.assertEqual(switched, [])

        # 3) P1-5：未打字失败（如 no_send_button）绝不写 _last_sent_text；residue_left 才写
        ui3 = ZeroFocusUI.__new__(ZeroFocusUI)
        ui3.prepared = (1234, 42, {'chatId': 'wx-a', 'chatType': 'private', 'displayName': '好友A'})
        ui3.draft = '好的，我待会儿帮你看看'
        ui3._zero = {'send': lambda *a, **kw: (False, 'no_send_button'), 'FOCUS_GUARD_TAIL': 0.0}
        with self.assertRaises(UIBlocked):
            ui3.commit()
        self.assertNotIn('wx-a', ui3._sent_cache())

        ui3.draft = '好的，我待会儿帮你看看'
        ui3._zero = {'send': lambda *a, **kw: (False, 'residue_left'), 'FOCUS_GUARD_TAIL': 0.0}
        with self.assertRaises(UIBlocked):
            ui3.commit()
        self.assertIn('wx-a', ui3._sent_cache())

        # 4) P2-1：Alt+Tab / 托盘溢出栏触发让权
        fg_u32 = SimpleNamespace(
            GetForegroundWindow=lambda: 1234,
            IsWindow=lambda h: h in (1234, 9999),
            GetWindowLongW=lambda h, idx: 0,
            GetWindow=lambda h, cmd: 0,
        )
        self._patch('user32', fg_u32)
        self._patch('_last_input_age_ms', lambda: 50)
        self._patch('_cursor_root_window', lambda: (5555, 'TopLevelWindowForOverflowXamlIsland'))
        self._patch('_user_switch_hotkey_active', lambda: False)
        g_overflow = self.z.FocusGuard(1234, user_fg=9999, z_anchor=9999)
        self.assertFalse(g_overflow._check_once())
        self.assertTrue(g_overflow.yielded)

        self._patch('_cursor_root_window', lambda: (9999, 'Chrome_WidgetWin_1'))
        self._patch('_user_switch_hotkey_active', lambda: True)
        g_hotkey = self.z.FocusGuard(1234, user_fg=9999, z_anchor=9999)
        self.assertFalse(g_hotkey._check_once())
        self.assertTrue(g_hotkey.yielded)

        # 5) P1-1：send() 尊重外部 focus_guard 的 yielded=True，点击后不再切回旧前台
        from contextlib import nullcontext
        restored = []
        sunk = []
        edit = object()
        seq = iter([
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你好', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='你好', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
            dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)),
        ])
        class FakeSender:
            focus_sent = True
            posted_units = 2
            def type_text(self, *a, **kw):
                return True, []
            def click_screen(self, *xy):
                pass
            def end_input(self):
                self.focus_sent = False
        self._patch('WeChatSender', lambda h: FakeSender())
        self._patch('_ensure_tree', lambda h, **kw: dict(nodes=[1] * 30, edit=edit, chat='测试群', value='', send_xy=(1, 2)))
        self._patch('_read_ui_live', lambda *a, **kw: next(seq))
        self._patch('_WriteGuard', nullcontext)
        self._patch('_window_pid', lambda *_: 42)
        self._patch('_restore_foreground', lambda *a, **kw: restored.append(a) or True)
        self._patch('_sink_behind', lambda *a, **kw: sunk.append(a) or True)
        self.z._MODE_CONFIRMED = ((1234, 42), 'utf16')
        yielded_guard = SimpleNamespace(yielded=True, user_fg=9999, z_anchor=9999)
        with patch.object(self.z.time, 'sleep', lambda *_: None):
            self.assertEqual(self.z.send('你好', chat='测试群', hwnd=1234, allow_switch=False, focus_guard=yielded_guard), (True, 'sent'))
        self.assertEqual(restored, [])
        self.assertEqual(sunk, [])


if __name__ == '__main__':
    unittest.main()
