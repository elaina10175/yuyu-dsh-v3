#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""微信 4.x 零焦点发送通道（移植自羽羽 v1 `examples/bg_sender.py`）。

v3 原先走「UIA SetFocus → SendKeys('{Enter}')」并强制把微信切到前台，实测会把
用户的会话页弄没。v1 这条路**结构上不碰前台**，故整体移植进来。

按 `docs/微信消息后台发送.md` 实现，三条腿全部走窗口消息：

    物化  SPI_SETSCREENREADER（让 Qt 把 UIA 树长出来）
    读    UIA FindAll(Descendants)，认聊天输入框 / Name=发送
    写    PostMessage WM_SETFOCUS → GBK 字节逐个 WM_CHAR → PostMessage 点发送

仅在点击意外激活微信且微信仍在前台时尝试归还原前台。
进程退出时还原 `SPI_SETSCREENREADER`（见 `shutdown()`）。

相对文档的三处补充（都是本机实测逼出来的）：

1. **物化兜底**：微信 4.2 上单独设 SPI 只长到 2 个节点，必须再走
   `wechatauto.accessibility.wake()` 的 gate RVA 热激活。这里自动降级。
2. **`open_chat()`**：文档假设「已切到目标会话」，桥接要自己切，所以多点一次
   会话列表行（只点列表，不碰搜索框）。
3. **权限**：`PostMessage` 受 UIPI 约束。微信提权、桥接不提权时全部静默失败，
   这里把 `ERROR_ACCESS_DENIED` 翻译成 `uipi_denied`，让调用方能给出人话提示。

对外只有两个函数：`send()` 和 `probe()`。`send()` 返回 `(ok, reason)`，
`reason` 是稳定的英文枚举，桥接据此决定要不要退回前台通道。
"""

import ctypes
import os
import re
import threading
import time
from ctypes import wintypes
from .chat_names import norm_chat_name

__all__ = [
    "send",
    "probe",
    "read_ui",
    "find_hwnd",
    "shutdown",
    "encode_gbk",
    "strip_non_bmp",
    "norm_chat_name",
    "name_score",
    "WeChatSender",
]

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

# ---------------------------------------------------------------- 消息常量（文档 §4）
WM_SETFOCUS = 0x0007
WM_KILLFOCUS = 0x0008
WM_CHAR = 0x0102
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202

#: 文档 §4.6：WM_ACTIVATE (0x0006) **千万不要发**。
#: 伪焦点能骗（只改 Qt 内部状态），伪激活不能 —— 发了系统真的会把窗口切到前台。
#: 所以这里连常量都不定义，避免后来人顺手用上。

SPI_GETSCREENREADER = 0x0046
SPI_SETSCREENREADER = 0x0047

ERROR_ACCESS_DENIED = 5

#: 文档 §4.2 控件标识
CHAT_INPUT_AID = "chat_input_field"
CHAT_INPUT_AIDS = (CHAT_INPUT_AID, "input_field_")
CHAT_INPUT_CLASSES = ("mmui::ChatInputField", "mmui::RedesignChatInputField")
SEND_BUTTON_NAME = "发送"
SESSION_LIST_AIDS = ("session_list",)

#: 树「够用」的节点数门限：默认 2 个节点 = 没物化；62~67 = TreeWalker 断在中间；
#: 150+ = FindAll 拿到全部。20 是个宽松下限，能找到输入框就行。
MIN_NODES = 20

#: 会话行至少要这么宽，避免误点标题栏 / 未读小圆点之类的小控件
MIN_ROW_W = 60

#: 显示窗口但**不激活**（文档 §8.5 的「最小化不行」在本机实测里其实是「隐藏了不行」：
#: 微信缩到托盘时主窗 visible=False，控件树直接是 1 个节点）。
#: SW_SHOWNOACTIVATE 只显示、不抢前台，实测前后前台窗口号不变。
SW_SHOWNOACTIVATE = 4


def _dpi_awareness():
    """0=不感知 1=系统级 2=每显示器。

    文档 §4.8 的坑：UIA 的 `BoundingRectangle` 是**物理像素**，而 DPI 不感知的
    进程调 `ScreenToClient` 拿到的是**逻辑像素**坐标。两者差一个缩放比（本机
    150% 实测差 1.5 倍），点击就会落到别的控件上 —— 现象是「点了会话，页面变了，
    但输入框没了」。
    """
    try:
        v = ctypes.c_int(0)
        ctypes.WinDLL("shcore").GetProcessDpiAwareness(None, ctypes.byref(v))
        return int(v.value)
    except Exception:
        return 0


def ensure_dpi_aware():
    """尽量把进程切成 per-monitor DPI aware，让 UIA 坐标和 ScreenToClient 同一套。

    切不动（进程已经建过窗口 / 系统太老）时返回 False，调用方改用
    `PhysicalToLogicalPointForPerMonitorDPI` 手动换算。
    """
    if _dpi_awareness() != 0:
        return True
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):   # PER_MONITOR_AWARE_V2
            return True
    except Exception:
        pass
    try:
        ctypes.WinDLL("shcore").SetProcessDpiAwareness(2)              # PER_MONITOR
        return True
    except Exception:
        pass
    try:
        user32.SetProcessDPIAware()
        return True
    except Exception:
        return False


DPI_AWARE = ensure_dpi_aware()


# ---------------------------------------------------------------- 原型声明（文档 §5.1）
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT,
                                wintypes.WPARAM, wintypes.LPARAM]
user32.PostMessageW.restype = wintypes.BOOL
user32.ScreenToClient.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
user32.ScreenToClient.restype = wintypes.BOOL
user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
user32.FindWindowW.restype = wintypes.HWND
user32.GetForegroundWindow.restype = wintypes.HWND
user32.SystemParametersInfoW.argtypes = [wintypes.UINT, wintypes.UINT,
                                         ctypes.c_void_p, wintypes.UINT]
user32.SystemParametersInfoW.restype = wintypes.BOOL
user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL


class UipiDenied(RuntimeError):
    """微信完整性级别高于本进程，PostMessage 被 UIPI 拦了（文档 §10.1 ②）。"""


def _noop(*_a, **_kw):
    pass


def _is_blank(value):
    """微信输入框「空」时 UIA 读到的并不是空字符串，而是 '\\n'（有时带空格）。

    与 sticker_transport._is_blank 同一实测结论：按真值判空会把空框误判成
    「有草稿」（input_not_empty，bg 通道整体失效）；按 `== ''` 判发送结果又会
    把空框误判成 residue_left → 回退重发、同一条消息发两遍（M1）。
    所以一律「strip 后为空即认为空」。
    """
    return isinstance(value, str) and value.strip() == ""


# ---------------------------------------------------------------- 物化（文档 §4.1）
class _ScreenReader:
    """系统「屏幕阅读器」标志：开一次，进程内保持，退出时还原。

    文档要求「必须还原」。对一个常驻桥接来说，每条消息开一次关一次会让树反复塌缩
    （关掉标志后控件树会缩回去，下一条又要等 1 秒），所以这里按**进程生命周期**
    管理：第一次发送时打开，`atexit` / `shutdown()` 还原。

    注意：看门狗用 `os._exit()` 强杀进程时 atexit 不会跑，标志会留在开着的状态。
    原值只保存在本进程中，重启后无法还原上次启动前的值。
    """

    _lock = threading.Lock()
    _on = False
    _prev = 0

    @classmethod
    def enable(cls):
        with cls._lock:
            if cls._on:
                return
            prev = ctypes.c_uint(0)
            try:
                user32.SystemParametersInfoW(SPI_GETSCREENREADER, 0,
                                             ctypes.byref(prev), 0)
            except Exception:
                prev = ctypes.c_uint(0)
            cls._prev = int(prev.value)
            try:
                user32.SystemParametersInfoW(
                    SPI_SETSCREENREADER, 1, None, 0
                )
            except Exception:
                pass
            cls._on = True

    @classmethod
    def restore(cls):
        with cls._lock:
            if not cls._on:
                return
            try:
                user32.SystemParametersInfoW(
                    SPI_SETSCREENREADER, cls._prev, None, 0
                )
            except Exception:
                pass
            cls._on = False

    @classmethod
    def enabled(cls):
        v = ctypes.c_uint(0)
        try:
            user32.SystemParametersInfoW(SPI_GETSCREENREADER, 0,
                                         ctypes.byref(v), 0)
        except Exception:
            return False
        # 文档 §4.1：这个读回值不可信（树起来了它也可能是 0），只作调试参考
        return bool(v.value)


def find_hwnd():
    """按标题找微信主窗。类名会随 Qt 版本变，标题更稳（文档 §5.1）。"""
    for title in ("微信", "Weixin", "WeChat"):
        try:
            h = user32.FindWindowW(None, title)
        except Exception:
            h = 0
        if h:
            return int(h)
    return 0


_GATE_RVAS = {}


def _gate_pulse(hwnd, expected_pid=None):
    """把 wechatauto 的 accessibility gate 字节写成 0→1，强制 Qt 重新评估。

    为什么要自己写、不用 `wechatauto.accessibility.wake()`：

    - `wake(verify=True)` 用「顶层窗口类名是否以 `mmui::` 开头」判断成功。
      微信 4.2 的主窗类名**本来就是** `mmui::MainWindow`，所以它每次都报成功，
      哪怕 `FindAll(Descendants)` 只有 1 个节点（本机实测踩过）。
    - 微信进程跑久了，gate 字节可能停在 1 但控件树是空的。这时再写 1 没用，
      必须先归零再置 1，Qt 才会重新走一遍无障碍初始化。

    成功与否由调用方数节点，不看返回值。
    """
    try:
        from wechatauto.accessibility import AccessibilityGate as G
    except Exception:
        return False

    access = 0x0400 | 0x0010 | 0x0020 | 0x0008   # QI | VM_READ | VM_WRITE | VM_OP
    handle = None
    try:
        pid = G._pid_from_hwnd(hwnd)
        if not pid or (expected_pid is not None and pid != expected_pid):
            return False
        mod = G._weixin_dll_module(pid)
        if not mod:
            return False
        base, size, dll = mod
        try:
            mtime_ns = os.stat(dll).st_mtime_ns
        except OSError:
            mtime_ns = 0
        key = (dll, size, mtime_ns)
        if key not in _GATE_RVAS:
            _GATE_RVAS[key] = G._qaccessible_candidate_rvas(dll)[:4]
        cands = _GATE_RVAS[key]
        if not cands:
            return False
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel32.OpenProcess(access, False, pid)
        if not handle:
            return False
        for rva in cands:
            if not 0 <= int(rva) < int(size):
                continue
            addr = int(base) + int(rva)
            cur = G._read_process_byte(handle, addr)
            if cur not in (0, 1):
                continue
            if cur == 1:
                G._write_process_byte(handle, addr, 0)
                time.sleep(0.15)
            G._write_process_byte(handle, addr, 1)
        return True
    except Exception:
        return False
    finally:
        try:
            if handle:
                kernel32.CloseHandle(handle)
        except Exception:
            pass


def _read_ui_live(hwnd, log=None, *, expected_pid=None, deadline=None):
    """微信 4.2.2 在 WM_SETFOCUS 后可能收起控件树，只在树塌缩时重新物化。"""
    info = read_ui(hwnd)
    if (info.get("edit") is not None or len(info.get("nodes") or ()) >= MIN_NODES
            or (deadline is not None and time.monotonic() >= deadline)
            or not _gate_pulse(hwnd, expected_pid=expected_pid)):
        return info
    for _ in range(6):
        if deadline is not None and time.monotonic() >= deadline:
            break
        time.sleep(0.2 if deadline is None else min(0.2, max(0.0, deadline - time.monotonic())))
        info = read_ui(hwnd)
        if info.get("edit") is not None or len(info.get("nodes") or ()) >= MIN_NODES:
            if log:
                log("后台通道：控件树塌缩后已重新物化（%d 个节点）" % len(info.get("nodes") or ()))
            break
    return info


def _tree_ok(info, want_edit=False):
    if len(info["nodes"]) < MIN_NODES:
        return False
    if want_edit and info["edit"] is None:
        return False
    return True


def _ensure_tree(hwnd, log=None, unhide=True, want_edit=False, *, expected_pid=None):
    """保证控件树是物化的，返回一次 `read_ui()` 结果。

    顺序（每一步都不碰前台）：
      1. 窗口被隐藏（缩在托盘）→ `SW_SHOWNOACTIVATE` 显示出来；
      2. 开 `SPI_SETSCREENREADER`（Qt 靠它决定要不要暴露控件树）；
      3. 还不行就写 wechatauto 的 accessibility gate 字节（0→1 重新触发）。

    `want_edit=True` 时「树活着但输入框不在」也算不完整（微信停在通讯录/朋友圈
    时就是这样），会继续尝试物化；实在没有就返回现状，由调用方决定点会话还是放弃。
    """
    log = log or _noop

    if unhide:
        try:
            if (not user32.IsWindowVisible(hwnd)) or user32.IsIconic(hwnd):
                fg0 = user32.GetForegroundWindow()
                user32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)
                time.sleep(0.4)
                fg1 = user32.GetForegroundWindow()
                log("后台通道：窗口原来隐藏/最小化，已用「显示但不激活」拉出来（前台 %s → %s%s）"
                    % (fg0, fg1, "，没抢" if fg0 == fg1 else "，**被抢了**"))
        except Exception as e:
            log("后台通道：显示窗口失败 %r" % (e,))

    info = read_ui(hwnd)
    if _tree_ok(info, want_edit):
        return info
    if want_edit and info["edit"] is None and len(info["nodes"]) >= MIN_NODES:
        # 树是活的，只是没停在聊天页 —— 物化也变不出输入框，交给调用方点会话
        return info

    _ScreenReader.enable()
    time.sleep(1.2)                       # 文档 §4.1：实测 1~1.5 秒
    info = read_ui(hwnd)
    if _tree_ok(info, want_edit):
        log("后台通道：控件树已物化（SPI），%d 个节点" % len(info["nodes"]))
        return info

    if _gate_pulse(hwnd, expected_pid=expected_pid):
        # 写完之后 Qt 需要一点时间重建控件树；最多等 3 秒
        for _ in range(6):
            time.sleep(0.5)
            info = read_ui(hwnd)
            if _tree_ok(info, want_edit):
                log("后台通道：控件树已物化（gate 热激活），%d 个节点" % len(info["nodes"]))
                return info

    log("后台通道：控件树只有 %d 个节点，没物化" % len(info["nodes"]))
    return info


def tree_hint(nodes):
    """把「树没起来」翻译成一句能定位的话。"""
    if nodes >= MIN_NODES:
        return ""
    if nodes <= 1:
        return ("控件树只有 %d 个节点：微信没有把无障碍接口暴露出来。"
                "常见原因：①微信缩在托盘里（窗口隐藏）——先用 --bg-probe 看 visible；"
                "②微信 4.2.x 的 accessibility gate 与 wechatauto 的版本表对不上；"
                "③桥接没提权，读不动微信的控件树。" % nodes)
    return ("控件树只有 %d 个节点（物化了一半）：多半是 TreeWalker 断在中间，"
            "或微信刚启动还没长完，等 2 秒再试。" % nodes)


# ---------------------------------------------------------------- 发送端（文档 §5.1）
class WeChatSender:
    """只做三件事：点、写、收尾。全部不抢前台。"""

    def __init__(self, hwnd):
        self.hwnd = int(hwnd)

    @staticmethod
    def _lparam(x, y):
        return (y << 16) | (x & 0xFFFF)

    def _post(self, msg, wparam, lparam):
        if not user32.PostMessageW(self.hwnd, msg, wparam, lparam):
            err = ctypes.get_last_error()
            if err == ERROR_ACCESS_DENIED:
                raise UipiDenied("PostMessage 被拒绝：微信的完整性级别高于桥接")
            raise ctypes.WinError(err)
        return True

    def click_screen(self, sx, sy, settle=0.07):
        """在屏幕坐标处点击微信窗口。被遮挡也有效。（文档 §4.3 / §4.8 / §4.9）

        - 坐标必须转成**客户区**坐标（`ScreenToClient`）；
        - UIA 给的是物理像素；本进程不 DPI 感知时先换算成逻辑像素（§4.8）；
        - **必须先发 `WM_MOUSEMOVE`**：Qt 用 `WM_MOUSEMOVE` / `WM_MOUSELEAVE`
          维护 `m_mouseInside`，窗口被遮挡时系统不会送这两个消息，省略
          mousemove 时点击会被直接丢弃。
        """
        pt = wintypes.POINT(int(sx), int(sy))
        if not DPI_AWARE:
            # DPI 不感知：把物理坐标压回逻辑坐标，否则 150% 缩放下会点偏 1.5 倍
            try:
                user32.PhysicalToLogicalPointForPerMonitorDPI(
                    self.hwnd, ctypes.byref(pt))
            except Exception:
                pass
        if not user32.ScreenToClient(self.hwnd, ctypes.byref(pt)):
            raise ctypes.WinError(ctypes.get_last_error())
        lp = self._lparam(pt.x, pt.y)
        self._post(WM_MOUSEMOVE, 0, lp)
        self._post(WM_LBUTTONDOWN, 1, lp)          # wParam = MK_LBUTTON
        time.sleep(settle)
        self._post(WM_LBUTTONUP, 0, lp)

    def type_bytes(self, payload, char_gap=0.025, *, check_continue=None):
        """把已经编码好的 GBK 字节逐个投递。（文档 §4.5 / §4.7）

        微信把 `WM_CHAR` 的 wParam 当 **GBK 字节流**、低字节优先解释。
        直接发 UTF-16 码点会乱码（`鲸` U+9CB8 → `笢`），所以调用方必须
        先 `encode("gbk")` 再逐字节发。
        """
        return self.type_units(payload, char_gap, check_continue=check_continue)

    def type_units(self, units, char_gap=0.025, *, check_continue=None):
        """逐个投递码元或字节，每批重新核对目标。"""
        if check_continue and check_continue():
            return False
        self._post(WM_SETFOCUS, 0, 0)
        self.focus_sent = True
        self.posted_units = 0
        time.sleep(0.10)
        index = next_check = 0
        while index < len(units):
            # 首批提前复核一次，缩短开始输入时的切换风险窗口。
            if index >= next_check:
                if check_continue and check_continue():
                    return False
                next_check = 10 if not index else (index // 16 + 1) * 16
            unit = units[index]
            self._post(WM_CHAR, unit, 1)
            index += 1
            self.posted_units = index
            # 代理对连续投递，批次复核也不能插到两个码元之间。
            if 0xD800 <= unit <= 0xDBFF and index < len(units) and 0xDC00 <= units[index] <= 0xDFFF:
                self._post(WM_CHAR, units[index], 1)
                index += 1
                self.posted_units = index
            time.sleep(char_gap)
        return True

    def type_text(self, text, char_gap=0.025, strip_unencodable=True, mode="gbk", *, check_continue=None):
        """编码 + 打字。返回 `(ok, skipped_chars)`。

        mode: 'utf16'（微信 4.2+）或 'gbk'（老版本）。'auto' 交给调用方先探测。
        """
        if mode == "utf16":
            units = encode_utf16(text)
            if not units:
                return False, []
            return self.type_units(units, char_gap, check_continue=check_continue), []
        payload, skipped = encode_gbk(text, strip_unencodable)
        if not payload:
            return False, skipped
        return self.type_bytes(payload, char_gap, check_continue=check_continue), skipped

    def end_input(self):
        """收尾：清掉伪造的焦点状态，避免影响后续界面判断。（文档 §4.10）"""
        try:
            self._post(WM_KILLFOCUS, 0, 0)
        except Exception:
            pass


def strip_non_bmp(text):
    """微信 4.2 的 WM_CHAR 可能丢弃非 BMP 字符。"""
    return "".join(ch for ch in text if ord(ch) <= 0xFFFF)


def encode_utf16(text):
    """把文本编成 UTF-16LE 的 16 位码元序列（每个码元一个 WM_CHAR）。

    微信 4.2 起 `WM_CHAR` 的 wParam 不再当 GBK 字节解释，而是当**字符码**：
    发 GBK 字节会被当成 Latin-1 单字，于是「鲸鲸」变成「¾¨¾¨」。
    所以 4.2+ 必须按 UTF-16 码元发。
    """
    data = str(text or "").encode("utf-16-le", "surrogatepass")
    return [int.from_bytes(data[i:i + 2], "little") for i in range(0, len(data), 2)]


def _version_tuple(text):
    nums = [int(x) for x in str(text or "").replace("-", ".").split(".") if x.isdigit()]
    return tuple(nums) if len(nums) >= 2 else ()


def _exe_version(exe):
    """读正在运行的 Weixin.exe 自己的版本资源，读不到返回 ""。

    为什么优先读它：4.1.x 的用户机器上常常还留着升级前的 4.2 目录，
    以前「扫子目录取最高版本」会把 4.1 误判成 4.2 → 用 UTF-16 打字，
    中文全变乱码。exe 的版本资源跟着「当前装的是哪个版本」走，不受残留目录影响。
    """
    if not exe:
        return ""
    try:
        import win32api
        info = win32api.GetFileVersionInfo(exe, "\\")
        ms = int(info.get("ProductVersionMS") or 0)
        ls = int(info.get("ProductVersionLS") or 0)
        if ms or ls:
            return "%d.%d.%d.%d" % (ms >> 16, ms & 0xFFFF, ls >> 16, ls & 0xFFFF)
    except Exception:
        pass
    try:
        import ctypes
        from ctypes import wintypes

        size = wintypes.DWORD()
        ver = ctypes.WinDLL("version")
        path = ctypes.c_wchar_p(exe)
        if not ver.GetFileVersionInfoSizeW(path, ctypes.byref(size)) or not size.value:
            return ""
        buf = ctypes.create_string_buffer(size.value)
        if not ver.GetFileVersionInfoW(path, 0, size.value, buf):
            return ""
        ptr = ctypes.c_void_p()
        length = wintypes.UINT()
        if not ver.VerQueryValueW(buf, ctypes.c_wchar_p("\\"), ctypes.byref(ptr), ctypes.byref(length)):
            return ""
        fixed = ctypes.cast(ptr, ctypes.POINTER(wintypes.DWORD * 4)).contents
        ms, ls = int(fixed[2]), int(fixed[3])
        return "%d.%d.%d.%d" % (ms >> 16, ms & 0xFFFF, ls >> 16, ls & 0xFFFF)
    except Exception:
        return ""


def _mode_from_versions(candidates):
    """按可信度依次看候选版本号：第一个 >= 4.0 的说了算；都认不出返回 ""。

    不能「取所有候选里最高的版本」：4.1 的用户机器上常留着旧版/新版安装目录，
    取最大值会把 4.1 误判成 4.2，于是按 UTF-16 打字、中文全变乱码。
    """
    for text in candidates:
        v = _version_tuple(text)
        if v and v >= (4, 0):
            return "utf16" if v >= (4, 2) else "gbk"
    return ""


#: 打字编码的进程级缓存：第一次发送时用探针实测，之后直接用。
#: 为什么不用版本号：本机 4.1.15.56 实测**需要 UTF-16**，而 v1 的版本表把
#: 「< 4.2 = GBK」当成铁律 → 中文全部变成 `ºÃÁË` 这种乱码。版本号靠不住，
#: 只能问微信自己：投一个字进去，看它回显成什么。
_MODE_CONFIRMED = None


def _ambiguous(info, aliases):
    names = [aliases] if isinstance(aliases, str) else aliases
    keys = {norm_chat_name(name) for name in names}
    return sum(norm_chat_name(row) in keys for row, _ in info.get("rows", ())) > 1


def _same_input_reason(hwnd, initial, current, *, clearing=False):
    """UIA 每次枚举都可能创建新包装对象，按底层元素比较。"""
    chat = initial.get("chat")
    if not chat:
        return "chat-name-changed"
    old, new = initial.get("edit"), current.get("edit")
    if old is None or new is None:
        return "edit-missing"
    if current.get("chat") != chat:
        return "chat-name-changed"
    if _ambiguous(current, chat):
        return "chat-name-ambiguous"
    if current.get("value") is None:
        return "value-unreadable"
    try:
        root = current.get("ctrl")
        if current.get("hwnd", hwnd) != hwnd or (root is not None and root.NativeWindowHandle != hwnd):
            return "hwnd-mismatch"
        if initial.get("ctrl") is not None and (root is None or root.ProcessId != initial["ctrl"].ProcessId):
            return "pid-mismatch"
        if old is new:
            return None
        if hasattr(old, "Element") and hasattr(new, "Element"):
            from uiautomation.uiautomation import _AutomationClient
            same = _AutomationClient.instance().IUIAutomation.CompareElements(old.Element, new.Element)
            return None if same else "element-changed"
        # 无控件接口时只能靠可读正文确认发送，不能据此删除。
        if clearing or hasattr(old, "Element") or hasattr(new, "Element"):
            return "no-element-interface"
        return None
    except Exception:
        return "compare-error"


def _same_input(hwnd, initial, current, *, clearing=False):
    return _same_input_reason(hwnd, initial, current, clearing=clearing) is None


def _clear_input(hwnd, initial, expected, log=None, *, expected_pid=None):
    """只清原控件中仍属于本次输入的正文。禁止对当前焦点全选删除。"""
    try:
        pattern = initial["edit"].GetValuePattern()
        current = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
        if not _same_input(hwnd, initial, current, clearing=True) or current["value"] != expected:
            return None
        if current.get("ctrl") is not None and pattern.Value != expected:
            return None
        pattern.SetValue("")
        after = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
        if _same_input(hwnd, initial, after, clearing=True):
            return after["value"]
    except Exception:
        pass
    return None


def probe_char_mode(hwnd, sample="羽", log=None, *, initial=None, expected_pid=None):
    """只有写入正确且能清空同一会话的探针，才确认编码。"""
    log = log or _noop
    sender = WeChatSender(hwnd)
    attempted = False
    try:
        initial = initial or _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
        if not _is_blank(initial.get("value")):
            return None
        for mode in ("utf16", "gbk"):
            ready = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
            if not _same_input(hwnd, initial, ready) or not _is_blank(ready["value"]):
                return None
            attempted = True
            sender.type_text(sample, char_gap=0.05, mode=mode)
            time.sleep(0.45)
            current = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
            if not _same_input(hwnd, initial, current):
                return None
            value = current["value"]
            if _is_blank(value):
                continue
            if value not in (sample, sample + "\n", sample + "\r\n"):
                if mode == "utf16":
                    low = bytes(unit & 255 for unit in encode_utf16(sample))
                    signatures = {low.decode("gbk", "replace"), low.decode("latin1"),
                                  sample.encode("utf-16-le").decode("gbk", "replace")}
                    if value.rstrip("\r\n") in signatures and _is_blank(_clear_input(hwnd, initial, value, log=log, expected_pid=expected_pid)):
                        continue
                return None
            if _is_blank(_clear_input(hwnd, initial, value, log=log, expected_pid=expected_pid)):
                log("后台通道：实测打字编码 = %s" % mode)
                return mode
            return None
    except Exception as e:
        log("后台通道：打字编码探测失败 %s" % type(e).__name__)
    finally:
        if attempted:
            try:
                current = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
                if _same_input(hwnd, initial, current, clearing=True):
                    sender.end_input()
            except Exception:
                pass
    return None


def _window_pid(hwnd, initial):
    try:
        root = (initial or {}).get("ctrl")
        if root is not None:
            return int(root.ProcessId)
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        return pid.value
    except Exception:
        return 0


def detect_char_mode_cached(hwnd, log=None, *, initial=None, expected_pid=None):
    """按窗口缓存实测结果。回读失败时由发送方使缓存失效。"""
    global _MODE_CONFIRMED
    pid = _window_pid(hwnd, initial)
    if pid > 0 and _MODE_CONFIRMED and _MODE_CONFIRMED[0] == (hwnd, pid):
        return _MODE_CONFIRMED[1]
    mode = probe_char_mode(hwnd, log=log, initial=initial, expected_pid=expected_pid)
    if mode and pid > 0:
        _MODE_CONFIRMED = ((hwnd, pid), mode)
    return mode


def _draft_matches(actual, expected):
    if actual is None:
        return False
    actual = actual.replace("\r\n", "\n").rstrip("\r\n")
    expected = expected.replace("\r\n", "\n").rstrip("\r\n")
    # UIA 可能补末尾换行，WM_CHAR 写入时微信可能折叠正文内换行。
    return actual == expected or actual == expected.replace("\r", "").replace("\n", "")


def _is_own_residual(draft, expected):
    if draft is None or _is_blank(draft):
        return False
    draft_c, expected_c = "".join(draft.split()), "".join(expected.split())
    if len(draft_c) < 2:
        return len(expected_c) == 1 and draft_c == expected_c
    remaining = iter(expected_c)
    return expected_c.startswith(draft_c) or (len(draft_c) >= max(2, int(len(expected_c) * 0.6))
                                              and all(ch in remaining for ch in draft_c))


def detect_char_mode(hwnd=0):
    """按微信版本决定用哪种编码：4.2+ 用 UTF-16 码元，老版本仍然用 GBK 字节。

    版本号不一定在 exe 所在目录（4.2 的启动器在 Weixin\\Weixin.exe，
    真正的版本目录在 Weixin\\4.2.0.9\\ 下），所以按优先级依次确认，谁先给出
    可信版本号就用谁（以前是「所有候选取最大值」，残留目录会把 4.1 误判成 4.2）：
      1. 进程里加载的 Weixin.dll（最贴近正在跑的那份程序）；
      2. 正在跑的 exe 自己的版本资源（不受残留的旧/新版本目录干扰）；
      3. exe 目录本身能解析出版本号就用它；
      4. 以上都认不出，才扫 exe 旁边带 Weixin.dll 的子目录。
    都读不到就退回 GBK（老行为，宁可保持原状也不乱换）。
    """
    try:
        import os as _os
        import psutil
        import win32process
        h = int(hwnd or 0) or find_hwnd()
        if not h:
            return "gbk"
        _, pid = win32process.GetWindowThreadProcessId(h)
        exe = ""
        try:
            exe = psutil.Process(pid).exe() or ""
        except Exception:
            exe = ""

        ordered = []
        # 1) 已加载的 Weixin.dll
        try:
            from wechatauto.accessibility import AccessibilityGate
            mod = AccessibilityGate._weixin_dll_module(pid)
            if mod and mod[2]:
                ordered.append(_os.path.basename(_os.path.dirname(mod[2])))
        except Exception:
            pass
        # 2) 正在跑的 exe 的版本资源
        ordered.append(_exe_version(exe))
        # 3) exe 目录名
        if exe:
            ordered.append(_os.path.basename(_os.path.dirname(exe)))
        mode = _mode_from_versions(ordered)
        if mode:
            return mode
        # 4) 最后才扫子目录：老版本可能把版本号只写在目录名上
        if exe:
            root = _os.path.dirname(exe)
            best = ()
            try:
                for name in _os.listdir(root):
                    sub = _os.path.join(root, name)
                    if _os.path.isdir(sub) and _os.path.exists(_os.path.join(sub, "Weixin.dll")):
                        v = _version_tuple(name)
                        if v > best:
                            best = v
            except Exception:
                pass
            if best and best >= (4, 2):
                return "utf16"
    except Exception:
        return "gbk"
    return "gbk"


def encode_gbk(text, strip_unencodable=True):
    """逐字符编码成 GBK 字节流。

    返回 `(payload, skipped)`：
      - `payload` 是 `bytes`；`strip_unencodable=False` 且遇到编不了的字符时返回 `None`；
      - `skipped` 是被丢掉的字符列表（emoji / 生僻字 / 假名的一部分，文档 §8.1）。
    """
    buf = bytearray()
    skipped = []
    for ch in str(text or ""):
        try:
            buf += ch.encode("gbk")
        except UnicodeEncodeError:
            skipped.append(ch)
    if skipped and not strip_unencodable:
        return None, skipped
    return bytes(buf), skipped


# ---------------------------------------------------------------- 读取端（文档 §5.2）
def _uia():
    import uiautomation as auto
    return auto


def _descendants(control):
    """全部后代节点（等价于 FindAll）。

    文档 §4.1 注意事项第 2 条：用 `FindAll` 而不是 `TreeWalker`。逐层走的时候
    中间层没物化就断了，只能拿到 62~67 个节点；`FindAll(Descendants)` 能拿到 160+。
    """
    try:
        from uiautomation.uiautomation import _AutomationClient
        uia = _AutomationClient.instance().IUIAutomation
        arr = control.Element.FindAll(4, uia.CreateTrueCondition())   # 4=Descendants
        if arr is not None and arr.Length:
            auto = _uia()
            out = []
            for i in range(arr.Length):
                c = auto.Control.CreateControlFromElement(arr.GetElement(i))
                if c is not None:
                    out.append(c)
            return out
    except Exception:
        pass
    # 兜底：FindAll 用不了时递归 GetChildren（节点会少，但聊胜于无）
    out, level = [], [control]
    for _ in range(6):
        nxt = []
        for node in level:
            try:
                kids = node.GetChildren() or []
            except Exception:
                kids = []
            for k in kids:
                out.append(k)
                nxt.append(k)
        if not nxt:
            break
        level = nxt
    return out


def _aid_hit(aid, candidates):
    """AutomationId 容错匹配：旧版短名 / 新版点分路径都算命中。"""
    a = (aid or "").strip().lower()
    if not a:
        return False
    segs = a.split(".")
    for c in candidates:
        cl = (c or "").strip().lower()
        if cl and (a == cl or a.endswith("." + cl) or cl in segs):
            return True
    return False


def _is_chat_input(ctrl):
    ct = (getattr(ctrl, "ControlTypeName", "") or "").strip()
    if ct and ct != "EditControl":
        return False
    # 只认路径末段，避免命中输入框下的 qt_scrollarea_viewport。
    aid = (getattr(ctrl, "AutomationId", "") or "").strip().lower()
    if any(aid == key or aid.endswith("." + key) for key in CHAT_INPUT_AIDS):
        return True
    return (getattr(ctrl, "ClassName", "") or "").strip() in CHAT_INPUT_CLASSES


def read_ui(hwnd):
    """读控件：输入框（含当前会话名）、发送按钮中心点、会话列表行。

    返回 dict：`{"ctrl", "nodes", "edit", "chat", "value", "send_xy", "rows"}`；
    树没物化时 `nodes` 为空、其余为 None / 空列表。
    """
    info = {"ctrl": None, "nodes": [], "edit": None, "chat": None,
            "value": None, "send_xy": None, "rows": []}
    if not hwnd:
        return info
    try:
        auto = _uia()
        info["ctrl"] = auto.ControlFromHandle(hwnd)
    except Exception:
        return info
    if info["ctrl"] is None:
        return info

    nodes = _descendants(info["ctrl"])
    info["nodes"] = nodes

    for c in nodes:
        try:
            if _is_chat_input(c):
                info["edit"] = c
                break
        except Exception:
            continue

    if info["edit"] is not None:
        try:
            info["chat"] = norm_chat_name(info["edit"].Name)
        except Exception:
            pass
        try:                                  # 文档 §11 第 2 步：能读出 Value 说明树是对的
            info["value"] = info["edit"].GetValuePattern().Value or ""
        except Exception:
            info["value"] = None

    for c in nodes:                            # 文档 §5.2：发送按钮中心点（屏幕坐标）
        try:
            if (c.Name or "").strip() == SEND_BUTTON_NAME and "Button" in c.ControlTypeName:
                r = c.BoundingRectangle
                info["send_xy"] = (r.left + (r.right - r.left) // 2,
                                   r.top + (r.bottom - r.top) // 2)
                break
        except Exception:
            continue

    lst = None
    for c in nodes:
        try:
            if _aid_hit(getattr(c, "AutomationId", ""), SESSION_LIST_AIDS):
                lst = c
                break
        except Exception:
            continue
    if lst is not None:
        level = [lst]
        for _ in range(4):                     # 行常常隔一层容器，按层找带名字的节点
            nxt, named = [], []
            for node in level:
                try:
                    kids = node.GetChildren()
                except Exception:
                    kids = []
                for k in kids:
                    nxt.append(k)
                    nm = norm_chat_name(getattr(k, "Name", "") or "")
                    if nm:
                        named.append((nm, k))
            if named:
                info["rows"] = named
                break
            level = nxt
            if not level:
                break
    return info


# ---------------------------------------------------------------- 会话切换
def _tokens(text):
    for ch in ("，", ",", ";", "；", "/"):
        text = text.replace(ch, "、")
    return [t.strip() for t in text.split("、") if t.strip()]


def name_score(alias, name):
    """名字有多像：0 完全相同，1 成员名集合吻合，2 包含，None 不像。

    微信里没命名的群，会话列表显示的是成员名（「成员甲、成员乙『示例群』」），
    跟数据库里的群名对不上，所以多给一档「成员名集合」比较。
    """
    alias = str(alias or "").strip()
    name = str(name or "").strip()
    if not alias or not name:
        return None
    if alias == name:
        return 0
    ntok = _tokens(name)
    if len(ntok) >= 2:
        atok = _tokens(alias)
        if atok and all(t in atok for t in ntok):
            return 1
    if name.startswith(alias) or alias.startswith(name) or alias in name or name in alias:
        return 2
    return None


def _chat_is_target(current, aliases, *, exact=False):
    """当前会话名是否就是目标会话，返回 (是否通过, 当前名)。

    只认 name_score 的 0（完全相同）和 1（未命名群的成员名集合），**不认 2（包含）**：
    「群A」和「群A2」在包含匹配下互认，点错了也当切过去了，正文就发到别的群。
    这条判据和 engine._chat_identity_level 保持一致。
    """
    cur = str(current or "").strip()
    keys = aliases if isinstance(aliases, (list, tuple, set)) else [aliases]
    keys = [str(a or "").strip() for a in keys if str(a or "").strip()]
    if not cur or not keys:
        return False, cur
    if exact:
        return norm_chat_name(cur) in {norm_chat_name(key) for key in keys}, cur
    best = None
    for a in keys:
        sc = name_score(a, cur)
        if sc is not None and (best is None or sc < best):
            best = sc
    return (best is not None and best <= 1), cur


def _restore_foreground(hwnd, *, only_if_hwnd=0):
    """把前台还给指定窗口；切会话点击会让 Qt 主动激活微信，点完立刻还。"""
    if not hwnd:
        return False
    try:
        fg = user32.GetForegroundWindow()
        if not only_if_hwnd or fg != only_if_hwnd:
            return False
        tid_fg = user32.GetWindowThreadProcessId(fg, None)
        tid_me = kernel32.GetCurrentThreadId()
        user32.AttachThreadInput(tid_me, tid_fg, True)
        try:
            if user32.GetForegroundWindow() != only_if_hwnd:
                return False
            user32.BringWindowToTop(hwnd)
            if user32.GetForegroundWindow() not in (hwnd, only_if_hwnd):
                return False
            user32.SetForegroundWindow(hwnd)
        finally:
            user32.AttachThreadInput(tid_me, tid_fg, False)
        return user32.GetForegroundWindow() == hwnd
    except Exception:
        return False


def open_chat(sender, aliases, timeout=6.0, log=None, restore_to=0, *, exact=False, expected_pid=None):
    """在会话列表里点开目标会话。返回是否已切过去。

    只点列表行、不碰搜索框：4.1.15+ 搜索入口是收起的，展开要额外点一次；
    而机器人回消息时，那个会话本来就在列表最上面。

    会话列表只有最近 9~12 个会话，更早的找不到 —— 这时返回 False，
    调用方退回前台通道（那边会自己搜索）。
    """
    log = log or _noop
    if isinstance(aliases, str):
        aliases = [aliases]
    aliases = [norm_chat_name(a) for a in (aliases or []) if str(a or "").strip()]
    if not aliases:
        return False

    info = read_ui(sender.hwnd)
    cur = info["chat"]
    current_matches = cur and norm_chat_name(cur) in aliases
    if _ambiguous(info, aliases):
        return False

    scored = []
    for nm, ctrl in info.get("rows", ()):
        normalized = norm_chat_name(nm)
        best = None
        for a in aliases:
            sc = name_score(a, normalized)
            if sc is None or (exact and sc != 0):
                continue
            cand = (sc, abs(len(normalized) - len(a)), nm, ctrl)
            if best is None or cand[:2] < best[:2]:
                best = cand
        if best is not None:
            scored.append(best)
    scored.sort(key=lambda x: (x[0], x[1]))
    if len(scored) > 1 and scored[0][:2] == scored[1][:2]:
        return False
    if current_matches or not scored:
        return bool(current_matches)
    _sc, _d, nm, ctrl = scored[0]
    try:
        r = ctrl.BoundingRectangle
        if (r.right - r.left) < MIN_ROW_W:
            return False
        sender.click_screen((r.left + r.right) // 2, (r.top + r.bottom) // 2)
        if restore_to:
            _restore_foreground(restore_to, only_if_hwnd=sender.hwnd)
    except Exception as e:
        log("后台通道：点会话行失败 %r" % (e,))
        return False

    deadline = time.time() + max(1.0, float(timeout))
    rematerialized = False
    while time.time() < deadline:
        time.sleep(0.3)
        info = read_ui(sender.hwnd)
        cur = info["chat"]
        if _ambiguous(info, nm):
            return False
        if cur and norm_chat_name(nm) == norm_chat_name(cur):
            log("后台通道：已切到会话 %r" % (nm,))
            return True
        # 点完之后控件树可能被微信重建（实测会从 150 掉到 81、输入框暂时消失），
        # 这时再补一次物化，别急着判失败。
        if not rematerialized and len(info["nodes"]) < MIN_NODES:
            rematerialized = True
            _ensure_tree(sender.hwnd, log=log, expected_pid=expected_pid)
    log("后台通道：切会话超时（目标 %r，当前 %r）" % (nm, cur))
    return False


# ---------------------------------------------------------------- 发送互斥（M3）
_SEND_LOCK = threading.Lock()          # 同进程：并发 worker 别交错写同一个输入框
_MUTEX_NAME = "Local\\whale_bg_send"   # 跨进程：--bg-send CLI 与常驻桥接共用


def _acquire_named_mutex(timeout_ms=20000):
    """跨进程互斥：CreateMutexW + WaitForSingleObject。

    fail-open：创建失败（非 Windows / 权限不足）或等超时都返回 None，
    调用方退化为只用模块锁 —— 互斥拿不到绝不能让发送本身失败。
    """
    try:
        kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL,
                                          wintypes.LPCWSTR]
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel32.WaitForSingleObject.restype = wintypes.DWORD
        kernel32.ReleaseMutex.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        h = kernel32.CreateMutexW(None, False, _MUTEX_NAME)
        if not h:
            return None
        if kernel32.WaitForSingleObject(h, int(timeout_ms)) != 0:   # 0 = WAIT_OBJECT_0
            kernel32.CloseHandle(h)             # 等不到就不占，别把句柄泄漏出去
            return None
        return h
    except Exception:
        return None


def _release_named_mutex(handle):
    if not handle:
        return
    try:
        kernel32.ReleaseMutex(handle)
    except Exception:
        pass
    try:
        kernel32.CloseHandle(handle)
    except Exception:
        pass


class _WriteGuard:
    """写输入框序列（物化→open_chat→WM_CHAR→点发送）的互斥上下文。

    两级都 fail-open：命名互斥拿不到就只靠模块锁，绝不因为互斥失败而
    拒发。probe() 的写路径经 send() 进同一把锁，不用再包一层。
    """

    def __enter__(self):
        _SEND_LOCK.acquire()
        self.handle = _acquire_named_mutex()
        return self

    def __exit__(self, *exc):
        _release_named_mutex(getattr(self, "handle", None))
        _SEND_LOCK.release()
        return False


# ---------------------------------------------------------------- 组合：发一条
_MODE_LOGGED = set()


def send(text, chat=None, hwnd=0, log=None, char_gap=0.025,
         strip_unencodable=False, verify=True, unhide=True, char_mode="auto",
         allow_switch=True, mark=None, exact_chat=False, before_click=None,
         authorization_error=None, expected_pid=None, max_typing_seconds=None):
    """一步发完：物化 → 切会话 → 伪焦点打字 → 点发送 → 回读确认。

    返回 `(ok, reason)`。`reason` 是稳定枚举：

    | reason | ok | 含义 |
    | --- | --- | --- |
    | sent / sent_partial / sent_unverified | ✅ | 发出去了（partial=丢了 emoji 之类） |
    | no_window / minimized | ❌ | 微信没登录 / 最小化（最小化时不能物化，也不去还原） |
    | tree_not_ready / no_input_field | ❌ | 控件树没物化 / 当前不在聊天页 |
    | chat_not_found | ❌ | 会话不在列表里（退回前台通道搜索） |
    | no_send_button / input_not_empty | ❌ | 找不到按钮 / 输入框里还有草稿 |
    | input_unreadable / encoding_unverified / draft_mismatch | ❌ | 点发送前无法确认原文 |
    | gbk_unsupported | ❌ | 正文不能无损编码 |
    | empty_after_sanitize | ❌ | 移除非 BMP 字符后没有可发送的正文 |
    | uipi_denied | ❌ | 微信提权了，桥接没提权 |
    | residue_left | ❌ | 点了发送但输入框没清空 |
    | input_dirty | ❌ | 点击结果不明，仅核对回执 |
    | pre_click_error / window_changed | ❌ | 点击前中止 |
    """
    global _MODE_CONFIRMED
    log = log or _noop
    mark = mark or _noop
    text = "" if text is None else str(text).replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        return False, "empty"

    try:
        hwnd = int(hwnd or 0) or find_hwnd()
    except Exception:
        hwnd = 0
    if not hwnd:
        return False, "no_window"
    try:
        if user32.IsIconic(hwnd) and not unhide:
            # 文档 §8.5：最小化时不物化。unhide=True 时用「显示但不激活」拉出来，
            # 那样仍然不抢前台（实测），所以不必直接放弃。
            return False, "minimized"
    except Exception:
        pass

    sender = WeChatSender(hwnd)
    sender.focus_sent = False
    sender.posted_units = 0
    prev_fg = 0
    try:
        prev_fg = int(user32.GetForegroundWindow() or 0)
    except Exception:
        prev_fg = 0
    deadline_typing = time.monotonic() + max_typing_seconds if max_typing_seconds is not None else None
    click_started = False
    residue_left = False
    typing = False
    abort_reason = None
    # M3：整段写序列（物化 → open_chat → WM_CHAR → 点发送）进互斥：
    # 同进程模块锁防并发 worker，跨进程命名互斥防 --bg-send CLI 与常驻桥接交错。
    with _WriteGuard():
        try:
            info = _ensure_tree(hwnd, log=log, unhide=unhide, want_edit=bool(chat), expected_pid=expected_pid)
            if len(info["nodes"]) < MIN_NODES:
                return False, "tree_not_ready"

            # 先切会话，再看输入框：微信可能停在朋友圈 / 通讯录，
            # 这时 edit 不存在，但会话列表行还在，点一下就能回到聊天页。
            if chat:
                if _ambiguous(info, chat):
                    return False, "blocked:target-mismatch"
                cur_chat = info.get("chat")
                same, _cur = _chat_is_target(cur_chat, chat, exact=exact_chat)
                if not same:
                    if not allow_switch:
                        # 游戏/全屏时不许点列表切会话：点击会让微信抢前台。
                        return False, "need_switch"
                    if prev_fg == hwnd and info.get("edit") is not None and not _is_blank(info.get("value")):
                        # 用户正在前台微信的其他聊天框里打字：先避让，绝不把会话从用户手底下切走。
                        return False, "input_not_empty"
            if chat and allow_switch and not open_chat(sender, chat, log=log,
                                      restore_to=prev_fg if prev_fg != hwnd else 0, exact=exact_chat, expected_pid=expected_pid):
                return False, "chat_not_found"

            info = read_ui(hwnd)                   # 切过会话要重读（按钮位置会变）
            if info["edit"] is None:
                # 点完会话后微信会重建一次控件树（实测 150 → 81 再回来），补一次物化
                info = _ensure_tree(hwnd, log=log, unhide=False, expected_pid=expected_pid)
            if info["edit"] is None:
                return False, "no_input_field"
            if info["send_xy"] is None:
                return False, "no_send_button"
            # 硬闸：点开的那一行必须真是目标会话。以前只校验「点中的行名 == 当前会话」，
            # 名字只是「包含」关系（群A / 群A2）也会放行 —— 正文就发到别的群了。
            if chat:
                ok_same, _ = _chat_is_target(info.get("chat"), chat, exact=exact_chat)
                log("后台通道：目标核对%s" % ("通过" if ok_same else "未通过，拒绝发送"))
                if not ok_same:
                    return False, "chat_mismatch"
            if info["value"] is None:
                return False, "input_unreadable"
            if not _is_blank(info["value"]):
                return False, "input_not_empty"

            initial = info

            def read_typing_ui():
                return _read_ui_live(hwnd, log=log, expected_pid=expected_pid, deadline=deadline_typing)

            def checked_input(current, *, clearing=False, retry=False):
                diff = _same_input_reason(hwnd, initial, current, clearing=clearing)
                if retry and (diff in ("edit-missing", "value-unreadable", "compare-error")
                              or (diff == "chat-name-changed" and not current.get("chat"))):
                    time.sleep(0.15)
                    current = read_typing_ui()
                    diff = _same_input_reason(hwnd, initial, current, clearing=clearing)
                if diff:
                    log("后台通道：会话核对未通过（%s）" % diff)
                    mark("sameInputFail:" + diff)
                    return None
                return current

            if checked_input(info) is None:
                return False, "chat_mismatch"
            if expected_pid is not None and info.get("ctrl") is not None and info["ctrl"].ProcessId != expected_pid:
                return False, "window_changed"
            mark('inputReady')
            if deadline_typing is not None and len(text) * 0.004 + 2 > deadline_typing - time.monotonic():
                return False, "blocked:expired"
            mode = char_mode
            if mode in (None, "", "auto"):
                mode = detect_char_mode_cached(hwnd, log=log, initial=initial, expected_pid=expected_pid)
                if not mode:
                    return False, "encoding_unverified"
            if mode not in ("gbk", "utf16"):
                return False, "encoding_unverified"
            if mode == "utf16":
                text = strip_non_bmp(text)
                if _is_blank(text):
                    return False, "empty_after_sanitize"
            if mode == "gbk" and not strip_unencodable:
                try:
                    if text.encode("gbk").decode("gbk") != text:
                        return False, "gbk_unsupported"
                except UnicodeError:
                    return False, "gbk_unsupported"
            info = read_ui(hwnd)
            if checked_input(info) is None:
                return False, "chat_mismatch"
            if not _is_blank(info["value"]):
                return False, "input_not_empty"
            if authorization_error:
                reason = authorization_error()
                if reason:
                    return False, reason
            if mode not in _MODE_LOGGED:
                _MODE_LOGGED.add(mode)
                log("后台通道：打字编码 = %s（%s）" % (
                    mode,
                    "UTF-16 码元，微信 4.2+" if mode == "utf16"
                    else "GBK 字节，微信 4.1 及以前；4.2 上中文会变乱码，请检查版本探测"))
            if deadline_typing is not None:
                count = len(encode_utf16(text) if mode == "utf16" else encode_gbk(text)[0])
                remaining = deadline_typing - time.monotonic()
                if count * 0.004 + 2 > remaining:
                    return False, "blocked:expired"
                char_gap = max(0.004, min(char_gap, (remaining - 2.5) / max(count, 1)))

            def typing_error():
                if deadline_typing is not None and time.monotonic() >= deadline_typing:
                    return "blocked:expired"
                return authorization_error() if authorization_error else None

            def check_continue():
                nonlocal abort_reason
                abort_reason = typing_error()
                if not abort_reason:
                    if not user32.IsWindow(hwnd):
                        abort_reason = "window_changed"
                    else:
                        current = read_typing_ui()
                        abort_reason = typing_error()
                        if not abort_reason and checked_input(current, clearing=True) is None:
                            abort_reason = "chat_mismatch"
                return abort_reason

            mark('typingStarted')
            typing = True
            ok, skipped = sender.type_text(text, char_gap=char_gap,
                                           strip_unencodable=strip_unencodable, mode=mode,
                                           check_continue=check_continue)
            mark('typingFinished')
            if abort_reason:
                return False, abort_reason
            typing = False
            if not ok:
                # 编码就失败了，一个字都没投出去，不算残留
                return False, "gbk_unsupported"
            if skipped and not strip_unencodable:
                return False, "gbk_unsupported"
            if skipped:
                log("后台通道：GBK 编不了 %d 个字符，已跳过" % len(skipped))

            time.sleep(0.35)
            expected = encode_gbk(text)[0].decode("gbk") if skipped else text
            info = checked_input(read_typing_ui(), retry=True)
            if info is None:
                abort_reason = "chat_mismatch"
                return False, abort_reason
            draft = info["value"]
            if not _draft_matches(draft, expected):
                _MODE_CONFIRMED = None
                if (mode == "gbk" and draft.replace("\r\n", "\n").rstrip("\r\n")
                        == expected.encode("gbk").decode("latin-1").replace("\r\n", "\n").rstrip("\r\n")
                        or mode == "utf16" and _is_own_residual(draft, expected)):
                    _clear_input(hwnd, initial, draft, log=log, expected_pid=expected_pid)
                return False, "draft_mismatch"
            mark('draftVerified')

            # 数据库核对期间窗口、草稿和按钮位置都可能改变。
            reason = before_click() if before_click else None
            if reason:
                if reason not in ("chat_mismatch", "window_changed"):
                    _clear_input(hwnd, initial, draft, log=log, expected_pid=expected_pid)
                return False, reason
            current = checked_input(read_typing_ui(), retry=True)
            if current is None:
                abort_reason = "chat_mismatch"
                return False, abort_reason
            if current["value"] != draft:
                return False, "draft_mismatch"
            xy = current.get("send_xy")
            reason = authorization_error() if authorization_error else None
            if reason or xy is None:
                if reason not in ("chat_mismatch", "window_changed"):
                    _clear_input(hwnd, initial, draft, log=log, expected_pid=expected_pid)
                return False, reason or "no_send_button"

            click_started = True
            sender.click_screen(*xy)
            mark('clickPosted')
            time.sleep(0.10)
            if prev_fg and prev_fg != hwnd:
                _restore_foreground(prev_fg, only_if_hwnd=hwnd)
            time.sleep(0.30)
            partial = "sent_partial" if skipped else "sent"
            if not verify:
                return True, partial
            deadline = time.time() + 2.0
            while time.time() < deadline:
                current = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
                if checked_input(current) is None:
                    return True, "sent_unverified"
                if _is_blank(current["value"]):
                    time.sleep(0.1)
                    again = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
                    if checked_input(again) is None:
                        return True, "sent_unverified"
                    if again["value"] == draft:
                        residue_left = True
                        return False, "residue_left"
                    if not _is_blank(again["value"]):
                        return True, "sent_unverified"
                    if _same_input(hwnd, initial, again, clearing=True):
                        sender.end_input()
                    return True, partial
                if current["value"] != draft:
                    return True, "sent_unverified"
                time.sleep(0.2)
            residue_left = True
            return False, "residue_left"
        except UipiDenied:
            return False, "input_dirty" if click_started else "uipi_denied"
        except Exception as e:
            log("后台通道异常：%s" % type(e).__name__)
            return False, "input_dirty" if click_started else "pre_click_error"
        finally:
            if (sender.focus_sent and (not click_started or residue_left)
                    and abort_reason not in ("chat_mismatch", "window_changed")):
                try:
                    current = _read_ui_live(hwnd, log=log, expected_pid=expected_pid)
                    if _same_input(hwnd, initial, current, clearing=True):
                        if typing and sender.posted_units:
                            # UTF-16 已过滤非 BMP；GBK 的最后一个字可能只投递了首字节。
                            typed_text = (text[:sender.posted_units] if mode == "utf16" else
                                          encode_gbk(text)[0][:sender.posted_units].decode("gbk", "ignore"))
                            if typed_text and _is_own_residual(current["value"], typed_text):
                                _clear_input(hwnd, initial, current["value"], log=log, expected_pid=expected_pid)
                        sender.end_input()
                except Exception:
                    pass


# ---------------------------------------------------------------- 自检（文档 §11）
def probe(hwnd=0, log=print, with_send=None, unhide=True):
    """最小可用清单：物化 → 读 → 报数。默认不发消息。

    `with_send` 传字符串时顺便发一条（用于验证写通道），返回结果里带 `sent`。
    """
    log = log or _noop
    result = {"hwnd": 0, "iconic": False, "visible": False, "nodes": 0, "edit": False,
              "chat": None, "value": None, "send_xy": None, "rows": [],
              "fg_before": 0, "fg_after": 0, "stolen": False,
              "screen_reader": False, "sent": None}

    result["fg_before"] = int(user32.GetForegroundWindow() or 0)
    try:
        hwnd = int(hwnd or 0) or find_hwnd()
    except Exception:
        hwnd = 0
    result["hwnd"] = hwnd
    if not hwnd:
        log("没找到微信主窗口：确认微信已登录")
        return result
    result["iconic"] = bool(user32.IsIconic(hwnd))
    result["visible"] = bool(user32.IsWindowVisible(hwnd))
    log("主窗 hwnd = %s | 最小化 = %s | 可见 = %s"
        % (hwnd, result["iconic"], result["visible"]))

    try:
        info = _ensure_tree(hwnd, log=log, unhide=unhide)
        result["screen_reader"] = _ScreenReader.enabled()
        result["nodes"] = len(info["nodes"])
        result["edit"] = info["edit"] is not None
        result["chat"] = info["chat"]
        result["value"] = info["value"]
        result["send_xy"] = info["send_xy"]
        result["rows"] = [n for n, _c in info["rows"]][:8]

        log("① 物化：节点数 = %d（160+ 说明成功；2 说明没物化）" % result["nodes"])
        log("② 读：输入框 = %s | 当前会话 = %r | 输入框内容 = %r"
            % (result["edit"], result["chat"], result["value"]))
        log("   发送按钮中心 = %s" % (result["send_xy"],))
        log("   会话列表 = %s" % (result["rows"],))
        hint = tree_hint(result["nodes"])
        if hint:
            log("   ！" + hint)

        if with_send:
            ok, why = send(with_send, chat=None, hwnd=hwnd, log=log)
            result["sent"] = {"ok": ok, "reason": why}
            log("③ 写：发送 = %s（%s）" % (ok, why))
    finally:
        result["fg_after"] = int(user32.GetForegroundWindow() or 0)
        result["stolen"] = result["fg_before"] != result["fg_after"]
        log("前台 = %s → %s | 被抢 = %s | 现在可见 = %s"
            % (result["fg_before"], result["fg_after"], result["stolen"],
               bool(user32.IsWindowVisible(result["hwnd"]) if result["hwnd"] else 0)))
    return result


def shutdown():
    """进程退出时还原 `SPI_SETSCREENREADER`。"""
    _ScreenReader.restore()


import atexit  # noqa: E402  （放在文件尾部，避免污染上面的常量区）

atexit.register(shutdown)
