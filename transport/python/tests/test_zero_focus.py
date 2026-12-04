"""零焦点通道（移植自 v1 bg_sender）接入 v3 后的行为约定。

真机踩过的坑：v3 原来在群聊里强制把微信切前台，再用真实鼠标点「发送」，结果用户
的会话页被弄没。这组用例把「群聊必须走 zero_focus.send、不得回落到前台路径」钉住。
"""
import sys
import unittest
from pathlib import Path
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
    def _ensure_tree(self, hwnd, log=None, unhide=True, want_edit=False):
        return {'nodes': [object()] * 30, 'edit': object(), 'chat': self.chat, 'value': ''}

    def read_ui(self, hwnd):
        return {'nodes': [object()] * 30, 'edit': object(), 'chat': self.chat, 'value': ''}

    def _chat_is_target(self, current, aliases, *, exact=False):
        from yuyu_transport.chat_names import norm_chat_name
        normalize = norm_chat_name if exact else str
        return (normalize(current) in [normalize(a) for a in aliases], current)

    def open_chat(self, sender, aliases, timeout=6.0, log=None, restore_to=0, *, exact=False):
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
        ui.verify_group_window = lambda root, peer: None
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
        ui.prepared = (1234, 42, {'chatType': 'private', 'displayName': '测试主人'})
        ui.write('在呢。')
        self.assertEqual(zero.calls, [])          # 不立刻打字
        self.assertEqual(ui.draft, '在呢。')
        ui.commit()
        self.assertEqual(zero.calls, [('send', '在呢。', '测试主人', 1234)])
        self.assertIsNone(ui.draft)

    def test_prepare_private_never_touches_foreground_or_account_profile(self):
        """`prepare()` 私聊分支不许调 account_profile / _activate / _click_at。"""
        zero = _FakeZero(chat='测试主人')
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
        ui.prepare('wxid_test', {'chatType': 'private', 'displayName': '测试主人'},
                   'foreground-allowed')
        self.assertEqual(touched, [])
        self.assertEqual(ui.prepared[0], 1234)
        self.assertEqual(ui.prepared[2]['chatType'], 'private')

    def test_non_group_prepared_does_not_use_zero_focus(self):
        zero = _FakeZero()
        ui = self._ui(zero)
        ui.prepared = (1234, 42, {'chatType': 'sticker', 'displayName': '测试主人'})
        # 既不是私聊也不是群聊时仍走老路径，不误发。
        self.assertNotIn(('send', '在呢。', '测试主人', 1234), zero.calls)

    def test_prepare_group_switches_chat_through_zero_focus_not_foreground(self):
        zero = _FakeZero(chat='别的群')
        ui = self._ui(zero)
        ui.bind = lambda: type('Root', (), {'NativeWindowHandle': 1234, 'ProcessId': 42})()
        ui.profile_id = lambda report: 'wxid_test'
        ui.account_profile = lambda account_id: {}
        ui.prepared = None
        ui.prepare_group('wxid_test', {'chatType': 'group', 'displayName': '测试群',
                                       'groupMode': 'regular'}, 'background-only')
        self.assertIn(('open_chat', ['测试群']), zero.calls)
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

    def _patch(self, name, value):
        if name not in self._patched:
            self._patched[name] = getattr(self.z, name)
        setattr(self.z, name, value)

    def tearDown(self):
        self.z._MODE_CONFIRMED = self._saved
        for name, original in self._patched.items():
            setattr(self.z, name, original)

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
        self._patch('_clear_input', lambda hwnd, sender=None, log=None: '')

        mode = self.z.probe_char_mode(1234)
        self.assertEqual(mode, 'utf16')
        self.assertEqual(calls, ['utf16'])

    def test_cache_skips_second_probe(self):
        probed = []

        def fake_probe(hwnd, log=None):
            probed.append(hwnd)
            return 'utf16'

        self._patch('probe_char_mode', fake_probe)
        self.assertEqual(self.z.detect_char_mode_cached(1234), 'utf16')
        self.assertEqual(self.z.detect_char_mode_cached(1234), 'utf16')
        self.assertEqual(len(probed), 1)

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
                draft['value'] = text.encode('gbk').decode('latin-1') if kwargs['mode'] == 'gbk' else text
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
        self.z._MODE_CONFIRMED = (1234, 'gbk')
        self.assertEqual(self.z.send(text, chat='测试群', hwnd=1234), (False, 'draft_mismatch'))
        self.assertEqual(clicks, [])
        self.assertEqual(cleared, [text.encode('gbk').decode('latin-1')])
        self.assertIsNone(self.z._MODE_CONFIRMED)
        self._patch('probe_char_mode', lambda *args, **kwargs: 'utf16')
        stages = []
        self.assertEqual(self.z.send(text, chat='测试群', hwnd=1234, mark=stages.append), (True, 'sent'))
        self.assertEqual(stages, ['inputReady', 'typingStarted', 'typingFinished', 'draftVerified', 'clickPosted'])
        self.assertEqual(clicks, [(1, 2)])


if __name__ == '__main__':
    unittest.main()
