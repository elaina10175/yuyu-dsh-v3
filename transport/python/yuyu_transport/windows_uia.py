"""现役 UIA 库的集中适配；不调用其登录、自动换号、OCR 或发送重试路径。"""
import re
import time
import ctypes
from .chat_names import norm_chat_name
from .wechat_snapshots import driver_module, pinned_module

PINNED_UIA_SHA256 = "c0de617239142e752704b07c15f17f4bf852f13b19fe5b31f4f4f03eb339f6b5"


class UIBlocked(RuntimeError):
    pass


def uia_module():
    return driver_module("uia_driver", ("WeChatUIA",), PINNED_UIA_SHA256, UIBlocked)


class WindowsUI:
    def __init__(self):
        pinned_module()
        self.module = uia_module()
        # 与现役桥接一致统一物理坐标，避免 UIA 矩形与 Win32 点击在缩放屏幕上偏移。
        dpi = ctypes.windll.user32.SetThreadDpiAwarenessContext
        dpi.argtypes = [ctypes.c_void_p]; dpi.restype = ctypes.c_void_p
        self.old_dpi = dpi(ctypes.c_void_p(-4))
        self.engine = self.module.WeChatUIA(timeout=3, search_timeout=0.5)
        self.restore_handle = None

    def bind(self):
        # ensure_window() 会自动登录、拉前台或 OCR 降级，因此不用于此适配。
        if not self.engine.ensure_materialized(timeout=3):
            raise UIBlocked("WeChat UIA tree unavailable")
        root = self.engine._find_main()
        if root is None:
            raise UIBlocked("WeChat main window unavailable")
        self.engine._win = root
        return root

    def owned_popups(self, root):
        import win32process
        handles = []
        gui = self.module.win32gui
        def collect(hwnd, _):
            if hwnd != root.NativeWindowHandle and gui.IsWindowVisible(hwnd):
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                if pid == root.ProcessId:
                    handles.append(hwnd)
        gui.EnumWindows(collect, None)
        return [self.module.auto.ControlFromHandle(hwnd) for hwnd in handles]

    def nodes(self, root=None):
        root = root or self.bind()
        out, stack = [], [(root, 0)]
        while stack:
            node, depth = stack.pop()
            out.append(node)
            if len(out) > 5000:
                raise UIBlocked("UIA tree limit")
            if depth < 24:
                stack.extend((child, depth + 1) for child in reversed(node.GetChildren()))
        return out

    def layout(self):
        root = self.bind()
        return [dict(cls=node.ClassName, aid=node.AutomationId, name=(node.Name or "")[:80], type=node.ControlTypeName)
                for node in self.nodes(root)
                if node.ControlTypeName in ("EditControl", "ButtonControl") or any(s in (node.ClassName or "").lower() for s in ("avatar", "head", "profile", "tabbar"))]

    def navigation_layout(self):
        root = self.bind()
        nav = [n for n in self.nodes(root) if n.ClassName == "mmui::MainTabBar"]
        if len(nav) != 1:
            raise UIBlocked("navigation not unique")
        return [dict(cls=n.ClassName, aid=n.AutomationId, name=(n.Name or "")[:80], type=n.ControlTypeName)
                for n in self.nodes(nav[0])]

    def popup_layout(self):
        root = self.bind()
        return [dict(cls=n.ClassName, name=(n.Name or '')[:80], pid=n.ProcessId, hwnd=n.NativeWindowHandle,
                     offscreen=n.IsOffscreen, children=[dict(cls=c.ClassName,name=(c.Name or '')[:80]) for c in n.GetChildren()])
                for n in self.module.auto.GetRootControl().GetChildren() if n.ProcessId == root.ProcessId]

    def header_layout(self):
        root = self.bind(); box = root.BoundingRectangle
        result = []
        for node in self.nodes(root):
            rect = node.BoundingRectangle
            if rect.left >= box.left and rect.right <= box.left + (box.right-box.left)*0.09 and rect.top >= box.top and rect.bottom <= box.top + (box.bottom-box.top)*0.22:
                result.append(dict(cls=node.ClassName, aid=node.AutomationId, name=(node.Name or "")[:80], type=node.ControlTypeName,
                                   rect=[rect.left-box.left,rect.top-box.top,rect.right-box.left,rect.bottom-box.top]))
        return dict(root=[box.left,box.top,box.right,box.bottom], hits=result,
                    children=[dict(cls=n.ClassName, aid=n.AutomationId,name=(n.Name or "")[:40],rect=[n.BoundingRectangle.left,n.BoundingRectangle.top,n.BoundingRectangle.right,n.BoundingRectangle.bottom]) for n in root.GetChildren()])

    def _close_popup(self, popup):
        """只关弹出窗，绝不发 Escape。

        真机事故：以前用 `popup.SendKeys('{Escape}')` 收尾，而 Escape 在微信里是
        「退出当前会话回到会话列表」——弹出窗没接住这个键时，它落到主窗上，用户的
        聊天页就被关掉了（用户原话「把微信页面关了」）。
        改成给弹出窗自己的 hwnd 发 WM_CLOSE，作用域只在那个窗口。
        """
        try:
            hwnd = getattr(popup, 'NativeWindowHandle', 0)
            if hwnd:
                self.module.win32gui.PostMessage(hwnd, 0x0010, 0, 0)  # WM_CLOSE
                return True
        except Exception:
            pass
        return False

    def account_profile(self, expected_id):
        root = self.bind()
        self.engine._activate(root)
        if self.module.win32gui.GetForegroundWindow() != root.NativeWindowHandle:
            raise UIBlocked("WeChat foreground unavailable")
        chat = [n for n in self.nodes(root) if n.ClassName == "mmui::XTabBarItem" and n.Name == "微信"]
        if len(chat) != 1:
            raise UIBlocked("navigation anchor ambiguous")
        rect = chat[0].BoundingRectangle
        pid = root.ProcessId
        def owned_popups():
            return self.owned_popups(root)
        if owned_popups():
            raise UIBlocked("close existing WeChat dialog first")
        # 头像不暴露 UIA 节点；沿现役布局用已观测导航项推导点，随后以新弹出名片的精确 ID 硬核对。
        self.engine._click_at((rect.left+rect.right)//2, rect.top-(rect.bottom-rect.top))
        time.sleep(0.2)
        popups = owned_popups()
        report = []
        try:
            for popup in popups:
                texts = [n.Name or "" for n in self.nodes(popup)]
                compact = ''.join(''.join(texts).split())
                report.append(dict(cls=popup.ClassName, texts=texts, expectedIdPresent=expected_id in compact))
            return report
        finally:
            if popups:
                self._close_popup(popups[0])

    def profile_id(self, report):
        values = []
        for item in report:
            if item['cls'] != 'mmui::ProfileUniquePop':
                continue
            texts = [x.strip() for x in item['texts'] if x.strip()]
            for i, text in enumerate(texts):
                hit = re.fullmatch(r'微信号\s*[:：]\s*(\S*)', text)
                if hit:
                    values.append(hit[1] or (texts[i+1] if i+1 < len(texts) else ''))
        if len(values) != 1 or not values[0]:
            raise UIBlocked('profile identity unavailable or ambiguous')
        return values[0]

    def target_profile(self, peer):
        root = self.bind(); self.engine._activate(root)
        if self.owned_popups(root):
            raise UIBlocked('close existing WeChat dialog first')
        # 私聊成员按钮有稳定 UIA ID，不依赖消息内容、头像坐标或方向猜测。
        members = lambda:[n for n in self.nodes(root) if n.AutomationId == 'single_chat_member_cell']
        info = [n for n in self.nodes(root) if n.Name == '聊天信息' and n.AutomationId.endswith('.more_button')]
        if len(info) != 1:
            raise UIBlocked('chat information control unavailable')
        if not members():
            self.engine._click_ctrl(info[0])
        deadline = time.monotonic()+3
        targets = []
        while time.monotonic() < deadline:
            targets = members()
            if targets:
                break
            time.sleep(0.1)
        if len(targets) != 1 or targets[0].Name != peer['displayName']:
            raise UIBlocked('single private member identity ambiguous')
        target=targets[0]
        rect=target.BoundingRectangle
        self.profile_anchor=dict(member=[rect.left,rect.top,rect.right,rect.bottom],before=self.module.win32gui.GetCursorPos())
        self.engine._click_at((rect.left+rect.right)//2,rect.top+(rect.right-rect.left)//2)
        self.profile_anchor.update(after=self.module.win32gui.GetCursorPos())
        deadline=time.monotonic()+3;windows=[]
        while time.monotonic()<deadline:
            windows=self.owned_popups(root)
            if windows:
                break
            time.sleep(0.1)
        try:
            report = [dict(cls=p.ClassName, texts=[n.Name or '' for n in self.nodes(p)]) for p in windows]
            self.last_profile = report
            if self.profile_id(report) != peer['alias']:
                raise UIBlocked('target profile ID mismatch')
        finally:
            for p in windows:
                if p.ClassName == 'mmui::ProfileUniquePop':
                    self._close_popup(p)
            if members():
                self.engine._click_ctrl(info[0])
        return True

    def prepare(self, account_id, peer, focus_policy):
        if peer.get('chatType') == 'group':
            return self.prepare_group(account_id, peer, focus_policy)
        if focus_policy == 'foreground-allowed' and self.engine._find_main() is None:
            # 只恢复已经存在、已物化的聊天主窗口；不启动客户端或操作登录窗口。
            candidates=[]
            def collect(hwnd,_):
                pid=self.engine._pid_from_hwnd(hwnd)
                if not pid or not self.engine._weixin_dll_module(pid):
                    return
                node=self.engine._anchor(hwnd)
                if node is not None and node.ClassName in self.module.MAIN_CLASSES:
                    candidates.append(node)
            self.module.win32gui.EnumWindows(collect,None)
            if len(candidates)==1:
                foreground=self.module.win32gui.GetForegroundWindow()
                if foreground:
                    monitor=self.module.win32api.GetMonitorInfo(self.module.win32api.MonitorFromWindow(foreground))['Monitor']
                    rect=self.module.win32gui.GetClientRect(foreground)
                    origin=self.module.win32gui.ClientToScreen(foreground,(0,0))
                    if origin[0]<=monitor[0] and origin[1]<=monitor[1] and rect[2]>=monitor[2]-monitor[0] and rect[3]>=monitor[3]-monitor[1]:
                        raise UIBlocked('foreground fullscreen blocks focus change')
                self.engine._activate(candidates[0])
        root = self.bind()
        gui = self.module.win32gui
        foreground = gui.GetForegroundWindow()
        if foreground != root.NativeWindowHandle:
            if focus_policy != 'foreground-allowed':
                raise UIBlocked('background-only target is not foreground')
            if foreground:
                monitor = self.module.win32api.GetMonitorInfo(self.module.win32api.MonitorFromWindow(foreground))['Monitor']
                rect = gui.GetClientRect(foreground)
                origin = gui.ClientToScreen(foreground, (0,0))
                if origin[0] <= monitor[0] and origin[1] <= monitor[1] and rect[2] >= monitor[2]-monitor[0] and rect[3] >= monitor[3]-monitor[1]:
                    raise UIBlocked('foreground fullscreen blocks focus change')
        account = self.profile_id(self.account_profile(account_id))
        if account != account_id:
            raise UIBlocked('logged-in account mismatch')
        if self.engine.current_chat() != peer['displayName']:
            box = self.engine._search_box(self.engine._win, expand=False)
            if box is None or not self.engine._set_text(box, peer['alias']) or self.engine._read_edit_value(box) != peer['alias']:
                raise UIBlocked('search field unavailable')
            results = self.engine._collect_results(peer['alias'])
            exact = [r for r in results if r['name'] == peer['displayName']]
            if len(exact) != 1 or not self.engine._click_ctrl(exact[0]['cell']):
                raise UIBlocked('search target ambiguous')
            time.sleep(0.3)
        if self.engine.current_chat() != peer['displayName']:
            raise UIBlocked('current chat mismatch')
        self.target_profile(peer)
        self.engine._activate(self.engine._win)
        edit = self.engine._chat_input()
        if edit is None or self.engine._read_edit_value(edit) not in ('','\n','\r\n'):
            raise UIBlocked('draft is not known empty')
        self.prepared = (root.NativeWindowHandle, root.ProcessId, peer.copy())
        return True

    def _fullscreen_foreground(self, hwnd):
        gui, api = self.module.win32gui, self.module.win32api
        if not hwnd:
            return False
        monitor = api.GetMonitorInfo(api.MonitorFromWindow(hwnd))['Monitor']
        rect = gui.GetClientRect(hwnd)
        origin = gui.ClientToScreen(hwnd, (0, 0))
        return (origin[0] <= monitor[0] and origin[1] <= monitor[1]
                and rect[2] >= monitor[2]-monitor[0] and rect[3] >= monitor[3]-monitor[1])

    def _wait_foreground(self, handle, timeout=2.0):
        gui = self.module.win32gui
        deadline = time.monotonic() + timeout
        while True:
            if gui.GetForegroundWindow() == handle:
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.1)

    def _restore_foreground(self):
        # 自动切前台之后把控制权还给用户，避免发一条消息就把焦点留在微信上。
        handle, self.restore_handle = self.restore_handle, None
        if not handle:
            return
        try:
            if self.module.win32gui.IsWindow(handle):
                self.engine._force_foreground(handle)
        except Exception:
            pass

    def verify_group_window(self, root, peer, *, current_chat=None):
        expected = peer['displayName']
        count = peer.get('verifiedGroupMemberCount')
        normalize = lambda text: "".join((text or "").split())
        titles = [n for n in self.nodes(root) if (n.AutomationId or "").endswith(".big_title_line_h_view")]
        if count and peer.get('groupMode') != 'regular':
            # canary 测试群：成员数固定，标题必须精确等于「群名(人数)」。
            title_ok = len(titles) == 1 and titles[0].Name == f"{expected}({count})"
        else:
            # 常规群成员会变，成员数只做提示：标题允许「群名」或「群名(数字)」。
            title_ok = len(titles) == 1 and (
                normalize(titles[0].Name) == normalize(expected)
                or (normalize(titles[0].Name).startswith(normalize(expected))
                    and normalize(titles[0].Name)[len(normalize(expected)):].startswith("(")))
        current = self.engine.current_chat() or current_chat
        if peer.get('proactiveOrigin') is True:
            current_ok = norm_chat_name(current) == norm_chat_name(expected)
        else:
            current_ok = current == expected
        if not current_ok or not title_ok:
            raise UIBlocked('test group window could not be verified')
        if peer.get('groupMode') == 'regular' or (peer.get('proactiveOrigin') is True and count):
            # 常规群没有固定 anchor：同一句 @ 可能连续出现很多条，UI 层数气泡
            # 必然歧义；来源是否有效已由 message_evidence.group_origin_current
            # 直接查数据库核对，不要再让 UI 锚点阻断发送。
            return
        messages = self.engine._message_list()
        if messages is None:
            raise UIBlocked('test group chat anchor unavailable')
        bubbles = [
            normalize(node.Name) for node in self.nodes(messages)
            if (node.AutomationId or "").endswith(".chat_bubble_item_view") and not node.IsOffscreen
        ]
        for anchor in (peer.get('anchorText'),):
            if not anchor:
                raise UIBlocked('test group chat anchor unavailable')
            hits = bubbles.count(normalize(anchor))
            if hits > 1:
                # 同一句话在窗口里出现多次（刷屏/重复气泡）时无法确定绑的是哪一条。
                raise UIBlocked('test group chat anchor unavailable')
            if hits == 0 and peer.get('groupMode') != 'regular':
                raise UIBlocked('test group chat anchor unavailable')

    def prepare_group(self, account_id, peer, focus_policy):
        # 测试群沿用 canary 口径：必须已经在前台，适配器只核对、不自己切窗口。
        # 常规群允许自动把微信切回前台：只在非全屏时做，发完把原来的前台窗口还回去；
        # 全屏/游戏场景返回 fullscreen，让命令留在队列里等下一轮，而不是判死。
        root = self.bind()
        gui = self.module.win32gui
        foreground = gui.GetForegroundWindow()
        if foreground != root.NativeWindowHandle:
            # 常规群（regular）才允许自动切前台；canary 测试群保持「必须已在前台」。
            if peer.get('groupMode') != 'regular' or peer.get('autoForeground') is False:
                raise UIBlocked('test group must be open in foreground')
            if self._fullscreen_foreground(foreground):
                raise UIBlocked('foreground fullscreen blocks focus change')
            self.restore_handle = foreground
            self.engine._activate(root)
            if not self._wait_foreground(root.NativeWindowHandle):
                raise UIBlocked('wechat foreground unavailable')
        if self.owned_popups(root):
            raise UIBlocked('wechat popup open')
        # 常规群：窗口可能被恢复成会话列表、或停在别的聊天上（微信最小化/唤醒后很常见）。
        # 这里按群名重新开会话，再走后面的核对；canary 测试群不允许按名字选群。
        if peer.get('groupMode') == 'regular' and self.engine.current_chat() != peer['displayName']:
            if not self.engine.open_chat(peer['displayName']):
                raise UIBlocked('test group chat could not be opened')
            time.sleep(0.4)
        self.verify_group_window(root, peer)
        if self.profile_id(self.account_profile(account_id)) != account_id:
            raise UIBlocked('logged-in account mismatch')
        root = self.bind()
        if gui.GetForegroundWindow() != root.NativeWindowHandle:
            raise UIBlocked('wechat foreground unavailable')
        self.verify_group_window(root, peer)
        edit = self.engine._chat_input()
        if edit is None or self.engine._read_edit_value(edit) not in ('','\n','\r\n'):
            raise UIBlocked('draft is not known empty')
        self.prepared = (root.NativeWindowHandle, root.ProcessId, peer.copy())
        return True

    def _check_prepared(self):
        root = self.bind()
        handle, pid, peer = self.prepared
        if (root.NativeWindowHandle != handle or root.ProcessId != pid
                or self.module.win32gui.GetForegroundWindow() != handle
                or self.engine.current_chat() != peer['displayName']):
            raise UIBlocked('window or target changed during action')
        if peer.get('chatType') == 'group':
            self.verify_group_window(root, peer)
        return self.engine._chat_input()

    def friend_layout(self):
        root = self.bind(); self.engine._activate(root)
        row = self.engine._find_friend_row(); lst = self.engine._message_list()
        rect = lambda n:[n.BoundingRectangle.left,n.BoundingRectangle.top,n.BoundingRectangle.right,n.BoundingRectangle.bottom] if n else None
        return dict(root=rect(root),row=rect(row),rowClass=row.ClassName if row else None,list=rect(lst),
                    children=[dict(cls=n.ClassName,rect=rect(n)) for n in lst.GetChildren() if n.ClassName.startswith('mmui::Chat')][:12] if lst else [])

    def write(self, text):
        edit = self._check_prepared()
        if edit is None or self.engine._read_edit_value(edit) not in ('','\n','\r\n'):
            raise UIBlocked('draft changed before typing')
        pattern = edit.GetValuePattern()
        if pattern is None or pattern.IsReadOnly:
            raise UIBlocked('exact UIA text entry unavailable')
        edit.SetFocus()
        pattern.SetValue(text)
        if self.engine._read_edit_value(edit) != text:
            raise UIBlocked('draft differs from exact message')
        self.draft = text

    def commit(self):
        edit = self._check_prepared()
        if edit is None or self.engine._read_edit_value(edit) != self.draft:
            raise UIBlocked('draft changed before send')
        # 用回车发送，不再物理点击「发送」按钮：
        # _click_ctrl 会移动真实鼠标到控件随机点，窗口一挪就点到别处（关掉会话页/切到别的聊天）。
        # 只调用一次；返回值不能作为发送确认，后续必须读取新的本人消息。
        try:
            edit.SetFocus()
            edit.SendKeys('{Enter}', waitTime=0.05)
        except Exception:
            raise UIBlocked('send action result unknown')
        self._restore_foreground()


class ZeroFocusUI(WindowsUI):
    """零焦点适配：写/发都走 `zero_focus`（v1 `bg_sender.py`）的 PostMessage 通道。

    v3 原来的路子（强制前台 + SetFocus/SendKeys + 真实鼠标点击）在真机上会把用户的
    会话页弄没。v1 的 `bg_sender.send()` 全程只用 PostMessage（WM_SETFOCUS / WM_CHAR
    / WM_LBUTTONDOWN/UP），结构上不碰前台，也不会移动真实鼠标，所以这里改用它。

    **私聊与群聊都走这条路。** 曾经只覆盖群聊、私聊保留老的 `prepare/write/commit`，
    结果用户发私聊消息时又复现「把微信页面关了」：`WindowsUI.prepare()` 里
    `_activate()` 抢前台、`_click_at()` 把真实鼠标移到头像位置点一下，
    再加上 `account_profile()` 全程抢焦点。私聊是最高频路径，不能留这条老路。
    """

    _active_guard = None
    _tail_guard = None
    _guard_state = None
    _last_sent_text = None

    def __init__(self, verify_account_pid=None):
        super().__init__()
        self.verify_account_pid = verify_account_pid
        self._active_guard = None
        self._tail_guard = None
        self._guard_state = None
        self._last_sent_text = {}

    DRAFT_WAIT_CHECKS = 2
    DRAFT_WAIT_INTERVAL = 0.5
    OWN_RESIDUAL_TTL = 180.0
    RESIDUAL_PRONE_REASONS = ('residue_left', 'input_dirty', 'draft_mismatch', 'chat_mismatch', 'pre_click_error')

    @staticmethod
    def _chat_key(peer):
        return peer.get('chatId') or norm_chat_name(peer.get('displayName'))

    def _sent_cache(self):
        cache = self.__dict__.get('_last_sent_text')
        if cache is None:
            cache = {}
            self._last_sent_text = cache
        return cache

    def _remember_sent_text(self, peer, text):
        key = self._chat_key(peer)
        if not key or not text:
            return
        now = time.monotonic()
        cache = self._sent_cache()
        cache[key] = (text, now)
        if len(cache) > 64:
            cutoff = now - self.OWN_RESIDUAL_TTL
            self._last_sent_text = {k: v for k, v in cache.items() if v[1] >= cutoff}

    def _forget_sent_text(self, peer):
        key = self._chat_key(peer)
        if key:
            self._sent_cache().pop(key, None)

    def _start_focus_guard(self, zero, hwnd):
        prev_guard = self._active_guard or self._tail_guard
        carry_fg = 0
        carry_anchor = 0
        if prev_guard is not None:
            try:
                # 仅当上一轮尾随守卫线程确实仍在运行且未让权时才允许接力继承，
                # 避免几分钟后尾随线程早已退出却仍继承陈旧窗口，把正在看微信的用户踢回旧窗口。
                if (getattr(prev_guard, 'is_running', False)
                        and getattr(prev_guard, 'active', False)
                        and not getattr(prev_guard, 'yielded', False)):
                    carry_fg = int(getattr(prev_guard, 'user_fg', 0) or 0)
                    carry_anchor = int(getattr(prev_guard, 'z_anchor', 0) or 0)
            except Exception:
                pass
            try:
                prev_guard.stop(tail=0.0)
            except Exception:
                pass
        self._active_guard = None
        self._tail_guard = None
        capture = zero.get('capture_window_guard_state')
        if callable(capture):
            state = dict(capture(hwnd))
        else:
            fg = self._foreground_hwnd(zero, exclude=hwnd)
            state = {'hwnd': hwnd, 'user_fg': fg, 'z_anchor': 0}
        if not state.get('user_fg') and carry_fg and carry_fg != hwnd:
            u32 = zero.get('user32')
            try:
                if u32 is not None and u32.IsWindow(carry_fg):
                    state['user_fg'] = carry_fg
                    state['z_anchor'] = carry_anchor
            except Exception:
                pass
        self._guard_state = state
        guard_cls = zero.get('FocusGuard')
        if guard_cls is not None and state.get('user_fg'):
            try:
                self._active_guard = guard_cls(
                    hwnd,
                    user_fg=state['user_fg'],
                    z_anchor=state.get('z_anchor', 0),
                ).start()
            except Exception:
                self._active_guard = None
        return state

    def finish_attempt(self, *, tail=0.0):
        guard, self._active_guard = self._active_guard, None
        if guard is not None:
            try:
                guard.stop(tail=tail)
            except Exception:
                pass
            if tail and tail > 0:
                self._tail_guard = guard
        elif not tail and self._tail_guard is not None:
            # 显式 0ms 清理时不误杀已进入尾随的守卫；仅处理尚未移交的 active_guard。
            pass

    def _account_window(self):
        root = self.bind()
        verify = getattr(self, 'verify_account_pid', None)
        if callable(verify) and not verify(root.ProcessId):
            raise UIBlocked('logged-in account mismatch')
        return root

    def prepare(self, account_id, peer, focus_policy):
        """私聊与群聊统一入口：都走零焦点，都不抢前台、都不动真实鼠标。"""
        if peer.get('chatType') == 'group':
            return self.prepare_group(account_id, peer, focus_policy)
        return self.prepare_private(account_id, peer, focus_policy)

    def prepare_private(self, account_id, peer, focus_policy):
        root = self._account_window()
        zero = self._zero_module()
        guard_state = self._start_focus_guard(zero, root.NativeWindowHandle)
        try:
            ensure_kwargs = dict(expected_pid=root.ProcessId)
            if guard_state.get('user_fg'):
                ensure_kwargs.update(user_fg=guard_state['user_fg'], z_anchor=guard_state.get('z_anchor', 0))
            info = zero['_ensure_tree'](root.NativeWindowHandle, **ensure_kwargs)
            if len(info['nodes']) < zero['MIN_NODES']:
                raise UIBlocked('WeChat UIA tree unavailable')
            self._reject_duplicates(info, peer)
            info = zero['read_ui'](root.NativeWindowHandle)
            self._reject_duplicates(info, peer)
            same, _ = zero['_chat_is_target'](info.get('chat'), [peer['displayName']], exact=True)
            if not same or peer.get('proactiveOrigin') is True:
                # 用户正在前台微信的其他聊天里输入草稿时，绝不从用户手底下切走会话。
                if not same and self._is_wechat_foreground(zero, root.NativeWindowHandle) and info.get('edit') is not None and not zero['_is_blank'](info.get('value')):
                    raise UIBlocked('draft is not known empty')
                prev_fg = guard_state.get('user_fg') or self._foreground_hwnd(zero, exclude=root.NativeWindowHandle)
                open_kwargs = dict(exact=True, expected_pid=root.ProcessId)
                if prev_fg:
                    open_kwargs['restore_to'] = prev_fg
                    if guard_state.get('z_anchor'):
                        open_kwargs['z_anchor'] = guard_state['z_anchor']
                if not zero['open_chat'](zero['WeChatSender'](root.NativeWindowHandle),
                                         [peer['displayName']], **open_kwargs):
                    raise UIBlocked('private chat could not be opened')
                time.sleep(0.4)
                info = zero['read_ui'](root.NativeWindowHandle)
                self._reject_duplicates(info, peer)
                same, _ = zero['_chat_is_target'](info.get('chat'), [peer['displayName']], exact=True)
            if not same:
                raise UIBlocked('private chat window could not be verified')
            if info.get('edit') is None:
                raise UIBlocked('WeChat UIA tree unavailable')
            info = self._wait_draft_clear(zero, root.NativeWindowHandle, peer, info, expected_pid=root.ProcessId)
            self.prepared = (root.NativeWindowHandle, root.ProcessId, peer.copy())
            return True
        except Exception:
            self.finish_attempt(tail=0.0)
            raise

    @staticmethod
    def _foreground_hwnd(zero, *, exclude=0):
        try:
            u32 = zero.get('user32')
            fg = int(u32.GetForegroundWindow() or 0) if u32 is not None else 0
            return fg if fg and fg != exclude else 0
        except Exception:
            return 0

    @staticmethod
    def _is_wechat_foreground(zero, hwnd):
        try:
            u32 = zero.get('user32')
            return bool(u32 is not None and int(u32.GetForegroundWindow() or 0) == int(hwnd))
        except Exception:
            return False

    def _try_clear_own_residual(self, zero, hwnd, peer, info, *, expected_pid=None):
        """若输入框残留高置信度匹配本进程近期失败残留的正文且微信不在前台，则安全自清。"""
        value = info.get('value')
        if value is None or zero['_is_blank'](value):
            return info
        key = self._chat_key(peer)
        cache = self._sent_cache()
        entry = cache.get(key) if key else None
        if not entry:
            return info
        last_text, ts = entry
        if time.monotonic() - ts > self.OWN_RESIDUAL_TTL:
            cache.pop(key, None)
            return info
        # 微信在前台时绝不自动清，避免误清用户正在编辑的内容。
        if self._is_wechat_foreground(zero, hwnd):
            return info
        is_residual = zero.get('_is_strict_own_residual') or zero.get('_is_own_residual')
        clear_input = zero.get('_clear_input')
        if not callable(is_residual) or not callable(clear_input):
            return info
        if not is_residual(value, last_text):
            return info
        after = clear_input(hwnd, info, value, expected_pid=expected_pid)
        if after is not None and zero['_is_blank'](after):
            cache.pop(key, None)
            return zero['read_ui'](hwnd)
        return info

    def _wait_draft_clear(self, zero, hwnd, peer, info, *, expected_pid=None):
        if info.get('value') is None or zero['_is_blank'](info['value']):
            return info
        info = self._try_clear_own_residual(zero, hwnd, peer, info, expected_pid=expected_pid)
        if info.get('value') is None or zero['_is_blank'](info['value']):
            return info
        for _ in range(self.DRAFT_WAIT_CHECKS):
            time.sleep(self.DRAFT_WAIT_INTERVAL)
            info = zero['read_ui'](hwnd)
            self._reject_duplicates(info, peer)
            same, _ = zero['_chat_is_target'](info.get('chat'), [peer['displayName']], exact=True)
            if not same or info.get('edit') is None:
                raise UIBlocked('draft is not known empty')
            if info.get('value') is None or zero['_is_blank'](info['value']):
                return info
        raise UIBlocked('draft is not known empty')

    @staticmethod
    def _reject_duplicates(info, peer):
        name = norm_chat_name(peer['displayName'])
        if not name or sum(norm_chat_name(row) == name for row, _ in info.get('rows', ())) > 1:
            raise UIBlocked('target profile ID mismatch')

    def _zero_module(self):
        if getattr(self, '_zero', None) is None:
            try:
                self._zero = self._load_zero_focus()
            except Exception:
                raise UIBlocked('zero focus channel unavailable')
        return self._zero

    def prepare_group(self, account_id, peer, focus_policy):
        root = self._account_window()
        zero = self._zero_module()
        guard_state = self._start_focus_guard(zero, root.NativeWindowHandle)
        try:
            ensure_kwargs = dict(expected_pid=root.ProcessId)
            if guard_state.get('user_fg'):
                ensure_kwargs.update(user_fg=guard_state['user_fg'], z_anchor=guard_state.get('z_anchor', 0))
            info = zero['_ensure_tree'](root.NativeWindowHandle, **ensure_kwargs)
            if len(info['nodes']) < zero['MIN_NODES']:
                raise UIBlocked('WeChat UIA tree unavailable')
            # 用 read_ui 校验当前是否已在目标群；不在就点会话列表行切过去（不碰搜索框、
            # 不抢前台）。找不到就明确失败，让命令留在队列里重试。
            self._reject_duplicates(info, peer)
            info = zero['read_ui'](root.NativeWindowHandle)
            self._reject_duplicates(info, peer)
            same, _ = zero['_chat_is_target'](info.get('chat'), [peer['displayName']], exact=True)
            if not same or peer.get('proactiveOrigin') is True:
                # 用户正在前台微信的其他聊天里输入草稿时，绝不从用户手底下切走会话。
                if not same and self._is_wechat_foreground(zero, root.NativeWindowHandle) and info.get('edit') is not None and not zero['_is_blank'](info.get('value')):
                    raise UIBlocked('draft is not known empty')
                prev_fg = guard_state.get('user_fg') or self._foreground_hwnd(zero, exclude=root.NativeWindowHandle)
                open_kwargs = dict(exact=True, expected_pid=root.ProcessId)
                if prev_fg:
                    open_kwargs['restore_to'] = prev_fg
                    if guard_state.get('z_anchor'):
                        open_kwargs['z_anchor'] = guard_state['z_anchor']
                if not zero['open_chat'](zero['WeChatSender'](root.NativeWindowHandle),
                                         [peer['displayName']], **open_kwargs):
                    raise UIBlocked('test group chat could not be opened')
                time.sleep(0.4)
                info = zero['read_ui'](root.NativeWindowHandle)
                self._reject_duplicates(info, peer)
                same, _ = zero['_chat_is_target'](info.get('chat'), [peer['displayName']], exact=True)
            if not same:
                raise UIBlocked('test group window could not be verified')
            if info.get('edit') is None:
                raise UIBlocked('WeChat UIA tree unavailable')
            # 锚点核对沿用原口径：常规群允许 anchor 已滚出视口（hits==0 放行），
            # 但 hits>1 说明刷屏歧义，拒发。
            self.verify_group_window(root, peer, current_chat=info.get('chat'))
            info = self._wait_draft_clear(zero, root.NativeWindowHandle, peer, info, expected_pid=root.ProcessId)
            self.prepared = (root.NativeWindowHandle, root.ProcessId, peer.copy())
            return True
        except Exception:
            self.finish_attempt(tail=0.0)
            raise

    def _load_zero_focus(self):
        from . import zero_focus
        return dict(zero_focus.__dict__)

    def write(self, text):
        # 私聊与群聊都走零焦点：只把正文记下来，真正投递在 commit 里一次完成
        # （zero_focus.send() 内部是「物化→切会话→打字→点发送→回读」一整段）。
        prepared = getattr(self, 'prepared', None)
        if not prepared or prepared[2].get('chatType') not in ('group', 'private'):
            raise UIBlocked('zero focus channel not prepared')
        self.draft = text

    def commit(self, *, mark=None, before_click=None, authorization_error=None, max_typing_seconds=None):
        prepared = getattr(self, 'prepared', None)
        if not prepared or prepared[2].get('chatType') not in ('group', 'private'):
            self.finish_attempt(tail=0.0)
            raise UIBlocked('zero focus channel not prepared')
        _handle, _pid, peer = prepared
        zero = self._zero_module()
        active_guard = self._active_guard
        guard_state = self._guard_state or {}
        options = dict(exact_chat=True, allow_switch=False, strip_unencodable=False,
                       before_click=before_click, authorization_error=authorization_error,
                       max_typing_seconds=max_typing_seconds, expected_pid=_pid)
        if active_guard is not None:
            options['focus_guard'] = active_guard
            if getattr(active_guard, 'yielded', False):
                options['prev_fg'] = 0
                options['z_anchor'] = 0
            else:
                options['prev_fg'] = int(getattr(active_guard, 'user_fg', 0) or 0)
                options['z_anchor'] = int(getattr(active_guard, 'z_anchor', 0) or 0)
        elif guard_state.get('user_fg') is not None:
            options['prev_fg'] = guard_state.get('user_fg', 0)
            options['z_anchor'] = guard_state.get('z_anchor', 0)
        text = self.draft
        tail = zero.get('FOCUS_GUARD_TAIL', 0.8)
        ok = False
        reason = None
        try:
            ok, reason = zero['send'](text, chat=peer['displayName'],
                                      hwnd=_handle, verify=True, mark=mark, **options)
        except Exception:
            self._remember_sent_text(peer, text)
            raise
        finally:
            self.draft = None
            self.finish_attempt(tail=tail)
        if ok:
            self._forget_sent_text(peer)
            return
        if str(reason) in self.RESIDUAL_PRONE_REASONS:
            self._remember_sent_text(peer, text)
        raise UIBlocked('zero focus send failed: ' + str(reason))

