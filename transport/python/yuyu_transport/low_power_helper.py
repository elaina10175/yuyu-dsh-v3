"""Windows 低功耗挂机辅助进程：免编译 Win32 刷新率、虚拟屏拓扑真熄屏、全局热键唤醒与防休眠保活。"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
import sys
import threading
import time

DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001
DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004
ENUM_CURRENT_SETTINGS = -1
DM_DISPLAYFREQUENCY = 0x00400000
CDS_TEST = 0x00000002
DISP_CHANGE_SUCCESSFUL = 0

ES_SYSTEM_REQUIRED = 0x00000001
ES_DISPLAY_REQUIRED = 0x00000002
ES_CONTINUOUS = 0x80000000

# CCD (Connecting and Configuring Displays) constants
QDC_ALL_PATHS = 0x00000001
QDC_ONLY_ACTIVE_PATHS = 0x00000002
DISPLAYCONFIG_PATH_ACTIVE = 0x00000001
DISPLAYCONFIG_PATH_MODE_IDX_INVALID = 0xFFFFFFFF
DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE = 1
DISPLAYCONFIG_MODE_INFO_TYPE_TARGET = 2
DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME = 1
DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME = 2
DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME = 4
DISPLAYCONFIG_PIXELFORMAT_32BPP = 4
DISPLAYCONFIG_ROTATION_IDENTITY = 1
DISPLAYCONFIG_SCALING_PREFERRED = 128
DISPLAYCONFIG_SCANLINE_ORDERING_UNSPECIFIED = 0

SDC_TOPOLOGY_SUPPLIED = 0x00000010
SDC_VALIDATE = 0x00000040
SDC_APPLY = 0x00000080
SDC_USE_SUPPLIED_DISPLAY_CONFIG = 0x00000020
SDC_ALLOW_CHANGES = 0x00000400
SDC_SAVE_TO_DATABASE = 0x00000200

# Hotkey constants
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_NOREPEAT = 0x4000
VK_CONTROL = 0x11
VK_MENU = 0x12
VK_ESCAPE = 0x1B
VK_SPACE = 0x20
VK_W = 0x57
VK_F12 = 0x7B
WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
PM_REMOVE = 0x0001


class DISPLAY_DEVICEW(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("DeviceName", wintypes.WCHAR * 32),
        ("DeviceString", wintypes.WCHAR * 128),
        ("StateFlags", wintypes.DWORD),
        ("DeviceID", wintypes.WCHAR * 128),
        ("DeviceKey", wintypes.WCHAR * 128),
    ]


class DEVMODEW(ctypes.Structure):
    _fields_ = [
        ("dmDeviceName", wintypes.WCHAR * 32),
        ("dmSpecVersion", wintypes.WORD),
        ("dmDriverVersion", wintypes.WORD),
        ("dmSize", wintypes.WORD),
        ("dmDriverExtra", wintypes.WORD),
        ("dmFields", wintypes.DWORD),
        ("dmPositionX", wintypes.LONG),
        ("dmPositionY", wintypes.LONG),
        ("dmDisplayOrientation", wintypes.DWORD),
        ("dmDisplayFixedOutput", wintypes.DWORD),
        ("dmColor", ctypes.c_short),
        ("dmDuplex", ctypes.c_short),
        ("dmYResolution", ctypes.c_short),
        ("dmTTOption", ctypes.c_short),
        ("dmCollate", ctypes.c_short),
        ("dmFormName", wintypes.WCHAR * 32),
        ("dmLogPixels", wintypes.WORD),
        ("dmBitsPerPel", wintypes.DWORD),
        ("dmPelsWidth", wintypes.DWORD),
        ("dmPelsHeight", wintypes.DWORD),
        ("dmDisplayFlags", wintypes.DWORD),
        ("dmDisplayFrequency", wintypes.DWORD),
        ("dmICMMethod", wintypes.DWORD),
        ("dmICMIntent", wintypes.DWORD),
        ("dmMediaType", wintypes.DWORD),
        ("dmDitherType", wintypes.DWORD),
        ("dmReserved1", wintypes.DWORD),
        ("dmReserved2", wintypes.DWORD),
        ("dmPanningWidth", wintypes.DWORD),
        ("dmPanningHeight", wintypes.DWORD),
    ]


class LUID(ctypes.Structure):
    _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]


class DISPLAYCONFIG_RATIONAL(ctypes.Structure):
    _fields_ = [("Numerator", wintypes.UINT), ("Denominator", wintypes.UINT)]


class DISPLAYCONFIG_2DREGION(ctypes.Structure):
    _fields_ = [("cx", wintypes.UINT), ("cy", wintypes.UINT)]


class POINTL(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]


class DISPLAYCONFIG_SOURCE_MODE(ctypes.Structure):
    _fields_ = [
        ("width", wintypes.UINT),
        ("height", wintypes.UINT),
        ("pixelFormat", wintypes.UINT),
        ("position", POINTL),
    ]


class DISPLAYCONFIG_VIDEO_SIGNAL_INFO(ctypes.Structure):
    _fields_ = [
        ("pixelRate", ctypes.c_uint64),
        ("hSyncFreq", DISPLAYCONFIG_RATIONAL),
        ("vSyncFreq", DISPLAYCONFIG_RATIONAL),
        ("activeSize", DISPLAYCONFIG_2DREGION),
        ("totalSize", DISPLAYCONFIG_2DREGION),
        ("videoStandard", wintypes.UINT),
        ("scanLineOrdering", wintypes.UINT),
    ]


class DISPLAYCONFIG_TARGET_MODE(ctypes.Structure):
    _fields_ = [("targetVideoSignalInfo", DISPLAYCONFIG_VIDEO_SIGNAL_INFO)]


class _DISPLAYCONFIG_MODE_UNION(ctypes.Union):
    _fields_ = [
        ("targetMode", DISPLAYCONFIG_TARGET_MODE),
        ("sourceMode", DISPLAYCONFIG_SOURCE_MODE),
    ]


class DISPLAYCONFIG_MODE_INFO(ctypes.Structure):
    _fields_ = [
        ("infoType", wintypes.UINT),
        ("id", wintypes.UINT),
        ("adapterId", LUID),
        ("u", _DISPLAYCONFIG_MODE_UNION),
    ]


class DISPLAYCONFIG_PATH_SOURCE_INFO(ctypes.Structure):
    _fields_ = [
        ("adapterId", LUID),
        ("id", wintypes.UINT),
        ("modeInfoIdx", wintypes.UINT),
        ("statusFlags", wintypes.UINT),
    ]


class DISPLAYCONFIG_PATH_TARGET_INFO(ctypes.Structure):
    _fields_ = [
        ("adapterId", LUID),
        ("id", wintypes.UINT),
        ("modeInfoIdx", wintypes.UINT),
        ("outputTechnology", wintypes.UINT),
        ("rotation", wintypes.UINT),
        ("scaling", wintypes.UINT),
        ("refreshRate", DISPLAYCONFIG_RATIONAL),
        ("scanLineOrdering", wintypes.UINT),
        ("targetAvailable", wintypes.BOOL),
        ("statusFlags", wintypes.UINT),
    ]


class DISPLAYCONFIG_PATH_INFO(ctypes.Structure):
    _fields_ = [
        ("sourceInfo", DISPLAYCONFIG_PATH_SOURCE_INFO),
        ("targetInfo", DISPLAYCONFIG_PATH_TARGET_INFO),
        ("flags", wintypes.UINT),
    ]


class DISPLAYCONFIG_DEVICE_INFO_HEADER(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.UINT),
        ("size", wintypes.UINT),
        ("adapterId", LUID),
        ("id", wintypes.UINT),
    ]


class DISPLAYCONFIG_SOURCE_DEVICE_NAME(ctypes.Structure):
    _fields_ = [
        ("header", DISPLAYCONFIG_DEVICE_INFO_HEADER),
        ("viewGdiDeviceName", wintypes.WCHAR * 32),
    ]


class DISPLAYCONFIG_TARGET_DEVICE_NAME(ctypes.Structure):
    _fields_ = [
        ("header", DISPLAYCONFIG_DEVICE_INFO_HEADER),
        ("flags", wintypes.UINT),
        ("outputTechnology", wintypes.UINT),
        ("edidManufactureId", wintypes.WORD),
        ("edidProductCodeId", wintypes.WORD),
        ("connectorInstance", wintypes.UINT),
        ("monitorFriendlyDeviceName", wintypes.WCHAR * 64),
        ("monitorDevicePath", wintypes.WCHAR * 128),
    ]


class DISPLAYCONFIG_ADAPTER_NAME(ctypes.Structure):
    _fields_ = [
        ("header", DISPLAYCONFIG_DEVICE_INFO_HEADER),
        ("adapterDevicePath", wintypes.WCHAR * 128),
    ]


def is_vdd_target(friendly_name: str, monitor_path: str, adapter_path: str = "") -> bool:
    """精确识别开源 Virtual Display Driver (MttVDD)，绝不误匹配 UU 远程 GameViewer。"""
    f = (friendly_name or "").strip().lower()
    mp = (monitor_path or "").strip().lower()
    if "mtt1337" in mp or "mttvdd" in mp or "mttvdd" in (adapter_path or "").lower():
        return True
    if "vdd by mtt" in f or f == "virtual display driver":
        return True
    return False


def is_other_virtual_target(friendly_name: str, monitor_path: str, adapter_path: str = "") -> bool:
    if is_vdd_target(friendly_name, monitor_path, adapter_path):
        return False
    ap = (adapter_path or "").strip().lower()
    f = (friendly_name or "").strip().lower()
    return "root#display#" in ap or "gameviewer" in f or "parsec" in f


def _win32_user32():
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.EnumDisplayDevicesW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(DISPLAY_DEVICEW),
        wintypes.DWORD,
    ]
    user32.EnumDisplayDevicesW.restype = wintypes.BOOL
    user32.EnumDisplaySettingsW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(DEVMODEW),
    ]
    user32.EnumDisplaySettingsW.restype = wintypes.BOOL
    user32.ChangeDisplaySettingsExW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.POINTER(DEVMODEW),
        wintypes.HWND,
        wintypes.DWORD,
        wintypes.LPVOID,
    ]
    user32.ChangeDisplaySettingsExW.restype = wintypes.LONG
    user32.GetDisplayConfigBufferSizes.argtypes = [
        wintypes.UINT,
        ctypes.POINTER(wintypes.UINT),
        ctypes.POINTER(wintypes.UINT),
    ]
    user32.GetDisplayConfigBufferSizes.restype = wintypes.LONG
    user32.QueryDisplayConfig.argtypes = [
        wintypes.UINT,
        ctypes.POINTER(wintypes.UINT),
        ctypes.POINTER(DISPLAYCONFIG_PATH_INFO),
        ctypes.POINTER(wintypes.UINT),
        ctypes.POINTER(DISPLAYCONFIG_MODE_INFO),
        wintypes.LPVOID,
    ]
    user32.QueryDisplayConfig.restype = wintypes.LONG
    user32.SetDisplayConfig.argtypes = [
        wintypes.UINT,
        ctypes.POINTER(DISPLAYCONFIG_PATH_INFO),
        wintypes.UINT,
        ctypes.POINTER(DISPLAYCONFIG_MODE_INFO),
        wintypes.UINT,
    ]
    user32.SetDisplayConfig.restype = wintypes.LONG
    user32.DisplayConfigGetDeviceInfo.argtypes = [ctypes.c_void_p]
    user32.DisplayConfigGetDeviceInfo.restype = wintypes.LONG
    return user32


def _query_ccd(flags: int = QDC_ALL_PATHS):
    user32 = _win32_user32()
    for _ in range(3):
        num_paths = wintypes.UINT()
        num_modes = wintypes.UINT()
        rc = int(user32.GetDisplayConfigBufferSizes(flags, ctypes.byref(num_paths), ctypes.byref(num_modes)))
        if rc != 0:
            return rc, [], []
        paths = (DISPLAYCONFIG_PATH_INFO * max(1, num_paths.value))()
        modes = (DISPLAYCONFIG_MODE_INFO * max(1, num_modes.value))()
        rc = int(user32.QueryDisplayConfig(flags, ctypes.byref(num_paths), paths, ctypes.byref(num_modes), modes, None))
        if rc == 0:
            return 0, list(paths[: num_paths.value]), list(modes[: num_modes.value])
        if rc != 122:  # ERROR_INSUFFICIENT_BUFFER
            return rc, [], []
    return 122, [], []


def _get_source_name(user32, adapter_id: LUID, source_id: int) -> str:
    sn = DISPLAYCONFIG_SOURCE_DEVICE_NAME()
    sn.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME
    sn.header.size = ctypes.sizeof(sn)
    sn.header.adapterId = adapter_id
    sn.header.id = source_id
    if user32.DisplayConfigGetDeviceInfo(ctypes.byref(sn)) == 0:
        return sn.viewGdiDeviceName
    return ""


def _get_target_name(user32, adapter_id: LUID, target_id: int) -> tuple[str, str]:
    tn = DISPLAYCONFIG_TARGET_DEVICE_NAME()
    tn.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME
    tn.header.size = ctypes.sizeof(tn)
    tn.header.adapterId = adapter_id
    tn.header.id = target_id
    if user32.DisplayConfigGetDeviceInfo(ctypes.byref(tn)) == 0:
        return tn.monitorFriendlyDeviceName, tn.monitorDevicePath
    return "", ""


def _get_adapter_name(user32, adapter_id: LUID) -> str:
    an = DISPLAYCONFIG_ADAPTER_NAME()
    an.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME
    an.header.size = ctypes.sizeof(an)
    an.header.adapterId = adapter_id
    an.header.id = 0
    if user32.DisplayConfigGetDeviceInfo(ctypes.byref(an)) == 0:
        return an.adapterDevicePath
    return ""


def probe_virtual_topology() -> dict:
    if sys.platform != "win32":
        return {
            "installed": False,
            "active": False,
            "onlyVirtual": False,
            "friendlyName": None,
            "monitorPath": None,
            "gdiDeviceName": None,
            "physicalTargets": [],
        }
    rc, paths, modes = _query_ccd(QDC_ALL_PATHS)
    if rc != 0:
        return {
            "installed": False,
            "active": False,
            "onlyVirtual": False,
            "friendlyName": None,
            "monitorPath": None,
            "gdiDeviceName": None,
            "physicalTargets": [],
            "error": f"query-ccd-{rc}",
        }
    user32 = _win32_user32()
    targets: dict[tuple[int, int, int], dict] = {}
    adapter_cache: dict[tuple[int, int], str] = {}
    for p in paths:
        if not p.targetInfo.targetAvailable:
            continue
        akey = (int(p.targetInfo.adapterId.LowPart), int(p.targetInfo.adapterId.HighPart))
        tkey = (akey[0], akey[1], int(p.targetInfo.id))
        active = bool(p.flags & DISPLAYCONFIG_PATH_ACTIVE)
        existing = targets.get(tkey)
        if existing and (existing["active"] or not active):
            continue
        if akey not in adapter_cache:
            adapter_cache[akey] = _get_adapter_name(user32, p.targetInfo.adapterId)
        apath = adapter_cache[akey]
        friendly, mpath = _get_target_name(user32, p.targetInfo.adapterId, int(p.targetInfo.id))
        gdi = _get_source_name(user32, p.sourceInfo.adapterId, int(p.sourceInfo.id)) if active else ""
        src_mode = None
        if active and p.sourceInfo.modeInfoIdx < len(modes):
            mi = modes[p.sourceInfo.modeInfoIdx]
            if mi.infoType == DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE:
                sm = mi.u.sourceMode
                src_mode = {
                    "width": int(sm.width),
                    "height": int(sm.height),
                    "posX": int(sm.position.x),
                    "posY": int(sm.position.y),
                    "pixelFormat": int(sm.pixelFormat),
                }
        targets[tkey] = {
            "friendlyName": friendly,
            "monitorPath": mpath,
            "adapterPath": apath,
            "targetId": int(p.targetInfo.id),
            "sourceId": int(p.sourceInfo.id),
            "active": active,
            "gdiDeviceName": gdi,
            "isVdd": is_vdd_target(friendly, mpath, apath),
            "isOtherVirtual": is_other_virtual_target(friendly, mpath, apath),
            "sourceMode": src_mode,
        }

    vdd_items = [t for t in targets.values() if t["isVdd"]]
    physical_items = [t for t in targets.values() if not t["isVdd"] and not t["isOtherVirtual"]]
    vdd = vdd_items[0] if vdd_items else None
    active_physical = [t for t in physical_items if t["active"]]
    return {
        "installed": vdd is not None,
        "verified": True,
        "physicalActiveCount": len(active_physical),
        "active": bool(vdd and vdd["active"]),
        "onlyVirtual": bool(vdd and vdd["active"] and len(active_physical) == 0),
        "friendlyName": vdd["friendlyName"] if vdd else None,
        "monitorPath": vdd["monitorPath"] if vdd else None,
        "gdiDeviceName": vdd["gdiDeviceName"] if vdd else None,
        "physicalTargets": [
            {
                "friendlyName": t["friendlyName"],
                "monitorPath": t["monitorPath"],
                "targetId": t["targetId"],
                "active": t["active"],
                "gdiDeviceName": t["gdiDeviceName"],
                "sourceMode": t["sourceMode"],
            }
            for t in physical_items
        ],
    }


def probe_displays() -> dict:
    if sys.platform != "win32":
        return {"ok": False, "supported": False, "displays": [], "virtualDisplay": probe_virtual_topology(), "error": "non-windows"}
    user32 = _win32_user32()
    displays = []
    index = 0
    while True:
        dd = DISPLAY_DEVICEW()
        dd.cb = ctypes.sizeof(dd)
        if not user32.EnumDisplayDevicesW(None, index, ctypes.byref(dd), 0):
            break
        index += 1
        if not (dd.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP):
            continue
        cur = DEVMODEW()
        cur.dmSize = ctypes.sizeof(cur)
        if not user32.EnumDisplaySettingsW(dd.DeviceName, ctypes.c_uint32(ENUM_CURRENT_SETTINGS).value, ctypes.byref(cur)):
            continue
        supported = set()
        mode_idx = 0
        while True:
            mode = DEVMODEW()
            mode.dmSize = ctypes.sizeof(mode)
            if not user32.EnumDisplaySettingsW(dd.DeviceName, mode_idx, ctypes.byref(mode)):
                break
            mode_idx += 1
            if (
                mode.dmPelsWidth == cur.dmPelsWidth
                and mode.dmPelsHeight == cur.dmPelsHeight
                and mode.dmBitsPerPel == cur.dmBitsPerPel
                and mode.dmDisplayFrequency > 0
            ):
                supported.add(int(mode.dmDisplayFrequency))
        displays.append(
            {
                "deviceName": dd.DeviceName,
                "adapterName": dd.DeviceString,
                "primary": bool(dd.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE),
                "width": int(cur.dmPelsWidth),
                "height": int(cur.dmPelsHeight),
                "bitsPerPel": int(cur.dmBitsPerPel),
                "frequency": int(cur.dmDisplayFrequency),
                "supportedFrequencies": sorted(supported),
                "isVirtual": dd.DeviceString.strip().lower() == "virtual display driver",
            }
        )
    vt = probe_virtual_topology()
    if vt.get("error"):
        return {"ok": False, "supported": True, "error": vt["error"], "displays": displays, "virtualDisplay": vt}
    return {"ok": True, "supported": True, "displays": displays, "virtualDisplay": vt}


def switch_virtual_only() -> dict:
    """只启用开源虚拟显示器（VDD by MTT），彻底断开所有物理屏幕。不写入数据库，断电重启自动恢复实体屏。"""
    if sys.platform != "win32":
        return {"ok": False, "error": "non-windows"}
    rc, paths, _ = _query_ccd(QDC_ALL_PATHS)
    if rc != 0:
        return {"ok": False, "error": f"query-ccd-{rc}"}
    user32 = _win32_user32()
    adapter_cache: dict[tuple[int, int], str] = {}
    chosen_path = None
    for p in paths:
        if not p.targetInfo.targetAvailable:
            continue
        akey = (int(p.targetInfo.adapterId.LowPart), int(p.targetInfo.adapterId.HighPart))
        if akey not in adapter_cache:
            adapter_cache[akey] = _get_adapter_name(user32, p.targetInfo.adapterId)
        friendly, mpath = _get_target_name(user32, p.targetInfo.adapterId, int(p.targetInfo.id))
        if is_vdd_target(friendly, mpath, adapter_cache[akey]):
            if chosen_path is None or p.sourceInfo.id == 0:
                chosen_path = p
                if p.sourceInfo.id == 0:
                    break
    if chosen_path is None:
        return {"ok": False, "error": "vdd-not-found"}

    out = (DISPLAYCONFIG_PATH_INFO * 1)()
    ctypes.memmove(ctypes.byref(out[0]), ctypes.byref(chosen_path), ctypes.sizeof(DISPLAYCONFIG_PATH_INFO))
    out[0].flags = DISPLAYCONFIG_PATH_ACTIVE
    out[0].sourceInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID
    out[0].targetInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID
    out[0].targetInfo.rotation = DISPLAYCONFIG_ROTATION_IDENTITY
    out[0].targetInfo.scaling = DISPLAYCONFIG_SCALING_PREFERRED
    out[0].targetInfo.scanLineOrdering = DISPLAYCONFIG_SCANLINE_ORDERING_UNSPECIFIED
    out[0].targetInfo.refreshRate.Numerator = 0
    out[0].targetInfo.refreshRate.Denominator = 0

    val_rc = int(user32.SetDisplayConfig(1, out, 0, None, SDC_VALIDATE | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES))
    if val_rc != 0:
        return {"ok": False, "error": f"sdc-validate-{val_rc}", "code": val_rc}
    apply_rc = int(user32.SetDisplayConfig(1, out, 0, None, SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES))
    if apply_rc != 0:
        return {"ok": False, "error": f"sdc-apply-{apply_rc}", "code": apply_rc}
    return {"ok": True, "probe": probe_displays()}


def switch_physical_only(saved_targets: list[dict] | None = None, *, save_to_database: bool = True) -> dict:
    """恢复物理显示器（按 monitorPath 精准还原布局），同时将虚拟屏断开隐形。"""
    if sys.platform != "win32":
        return {"ok": False, "error": "non-windows"}
    rc, paths, _ = _query_ccd(QDC_ALL_PATHS)
    if rc != 0:
        return {"ok": False, "error": f"query-ccd-{rc}"}
    user32 = _win32_user32()
    adapter_cache: dict[tuple[int, int], str] = {}
    # 按 target 分组所有候选路径
    by_target: dict[tuple[int, int, int], dict] = {}
    for p in paths:
        if not p.targetInfo.targetAvailable:
            continue
        akey = (int(p.targetInfo.adapterId.LowPart), int(p.targetInfo.adapterId.HighPart))
        if akey not in adapter_cache:
            adapter_cache[akey] = _get_adapter_name(user32, p.targetInfo.adapterId)
        apath = adapter_cache[akey]
        friendly, mpath = _get_target_name(user32, p.targetInfo.adapterId, int(p.targetInfo.id))
        if is_vdd_target(friendly, mpath, apath) or is_other_virtual_target(friendly, mpath, apath):
            continue
        tkey = (akey[0], akey[1], int(p.targetInfo.id))
        entry = by_target.setdefault(
            tkey,
            {"friendlyName": friendly, "monitorPath": mpath, "adapterKey": akey, "paths": []},
        )
        entry["paths"].append(p)

    if not by_target:
        return {"ok": False, "error": "no-physical-display-available"}

    wanted_specs: list[dict] = []
    if isinstance(saved_targets, list) and saved_targets:
        by_mpath = {e["monitorPath"].lower(): e for e in by_target.values() if e["monitorPath"]}
        for item in saved_targets:
            if not isinstance(item, dict):
                continue
            mp = str(item.get("monitorPath") or "").lower()
            if mp and mp in by_mpath:
                wanted_specs.append({"entry": by_mpath[mp], "sourceMode": item.get("sourceMode")})
    if not wanted_specs:
        for entry in by_target.values():
            wanted_specs.append({"entry": entry, "sourceMode": None})

    used_sources: set[tuple[int, int, int]] = set()
    chosen_paths: list[DISPLAYCONFIG_PATH_INFO] = []
    chosen_modes: list[DISPLAYCONFIG_MODE_INFO] = []

    for spec in wanted_specs:
        entry = spec["entry"]
        selected = None
        # 优先选还没被占用的 sourceId
        for candidate in sorted(entry["paths"], key=lambda x: int(x.sourceInfo.id)):
            skey = (int(candidate.sourceInfo.adapterId.LowPart), int(candidate.sourceInfo.adapterId.HighPart), int(candidate.sourceInfo.id))
            if skey not in used_sources:
                selected = candidate
                used_sources.add(skey)
                break
        if selected is None:
            continue
        cloned = DISPLAYCONFIG_PATH_INFO()
        ctypes.memmove(ctypes.byref(cloned), ctypes.byref(selected), ctypes.sizeof(DISPLAYCONFIG_PATH_INFO))
        cloned.flags = DISPLAYCONFIG_PATH_ACTIVE
        cloned.targetInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID
        cloned.targetInfo.rotation = DISPLAYCONFIG_ROTATION_IDENTITY
        cloned.targetInfo.scaling = DISPLAYCONFIG_SCALING_PREFERRED
        cloned.targetInfo.scanLineOrdering = DISPLAYCONFIG_SCANLINE_ORDERING_UNSPECIFIED
        cloned.targetInfo.refreshRate.Numerator = 0
        cloned.targetInfo.refreshRate.Denominator = 0

        sm = spec.get("sourceMode")
        if isinstance(sm, dict) and sm.get("width") and sm.get("height"):
            mi = DISPLAYCONFIG_MODE_INFO()
            mi.infoType = DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE
            mi.id = cloned.sourceInfo.id
            mi.adapterId = cloned.sourceInfo.adapterId
            mi.u.sourceMode.width = int(sm["width"])
            mi.u.sourceMode.height = int(sm["height"])
            mi.u.sourceMode.pixelFormat = int(sm.get("pixelFormat") or DISPLAYCONFIG_PIXELFORMAT_32BPP)
            mi.u.sourceMode.position.x = int(sm.get("posX") or 0)
            mi.u.sourceMode.position.y = int(sm.get("posY") or 0)
            cloned.sourceInfo.modeInfoIdx = len(chosen_modes)
            chosen_modes.append(mi)
        else:
            cloned.sourceInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID
        chosen_paths.append(cloned)

    if not chosen_paths:
        return {"ok": False, "error": "no-valid-physical-path"}

    path_arr = (DISPLAYCONFIG_PATH_INFO * len(chosen_paths))(*chosen_paths)
    mode_arr = (DISPLAYCONFIG_MODE_INFO * len(chosen_modes))(*chosen_modes) if chosen_modes else None
    mode_cnt = len(chosen_modes)
    flags = SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES
    if save_to_database:
        flags |= SDC_SAVE_TO_DATABASE

    apply_rc = int(user32.SetDisplayConfig(len(chosen_paths), path_arr, mode_cnt, mode_arr, flags))
    if apply_rc != 0 and mode_cnt > 0:
        # 如果带 sourceMode 恢复失败，降级为纯路径自动协商模式兜底，确保实体屏 100% 点亮
        for i in range(len(chosen_paths)):
            path_arr[i].sourceInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID
        apply_rc = int(user32.SetDisplayConfig(len(chosen_paths), path_arr, 0, None, flags))

    if apply_rc != 0:
        return {"ok": False, "error": f"sdc-restore-{apply_rc}", "code": apply_rc}
    return {"ok": True, "probe": probe_displays()}


def _pick_frequency(supported: list[int], requested: int | None, *, fallback_lowest: bool, prefer_highest: bool) -> int | None:
    if not supported:
        return None
    if prefer_highest:
        return max(supported)
    if requested is not None and requested in supported:
        return requested
    if fallback_lowest:
        if requested is not None:
            at_or_above = [f for f in supported if f >= requested]
            if at_or_above:
                return min(at_or_above)
        return min(supported)
    return None


def set_refresh(spec: dict) -> dict:
    if sys.platform != "win32":
        return {"ok": False, "supported": False, "results": [], "error": "non-windows"}
    probed = probe_displays()
    if not probed.get("ok"):
        return {"ok": False, "supported": False, "results": [], "error": probed.get("error", "probe-failed")}
    user32 = _win32_user32()
    by_name = {item["deviceName"]: item for item in probed["displays"]}
    targets = spec.get("targets")
    target_hz = spec.get("targetHz")
    prefer_highest = bool(spec.get("preferHighest"))
    fallback_lowest = bool(spec.get("fallbackLowest", True))

    plan: list[tuple[str, int | None, bool, bool]] = []
    if isinstance(targets, list) and targets:
        for item in targets:
            if not isinstance(item, dict):
                continue
            dev = item.get("deviceName")
            if not isinstance(dev, str) or dev not in by_name:
                continue
            req_hz = item.get("frequency")
            req_int = int(req_hz) if isinstance(req_hz, (int, float)) and int(req_hz) > 0 else None
            plan.append((dev, req_int, bool(item.get("fallbackLowest", False)), bool(item.get("preferHighest", False))))
    else:
        req_int = int(target_hz) if isinstance(target_hz, (int, float)) and int(target_hz) > 0 else None
        for item in probed["displays"]:
            plan.append((item["deviceName"], req_int, fallback_lowest, prefer_highest))

    results = []
    all_ok = True
    for dev, req_int, allow_fallback, use_highest in plan:
        info = by_name[dev]
        prev_hz = int(info["frequency"])
        supported = list(info["supportedFrequencies"])
        chosen = _pick_frequency(supported, req_int, fallback_lowest=allow_fallback, prefer_highest=use_highest)
        if chosen is None:
            results.append(
                {
                    "deviceName": dev,
                    "previousHz": prev_hz,
                    "appliedHz": prev_hz,
                    "changed": False,
                    "ok": False,
                    "error": "unsupported-frequency",
                }
            )
            all_ok = False
            continue
        if chosen == prev_hz:
            results.append(
                {
                    "deviceName": dev,
                    "previousHz": prev_hz,
                    "appliedHz": prev_hz,
                    "changed": False,
                    "ok": True,
                }
            )
            continue
        cur = DEVMODEW()
        cur.dmSize = ctypes.sizeof(cur)
        if not user32.EnumDisplaySettingsW(dev, ctypes.c_uint32(ENUM_CURRENT_SETTINGS).value, ctypes.byref(cur)):
            results.append(
                {
                    "deviceName": dev,
                    "previousHz": prev_hz,
                    "appliedHz": prev_hz,
                    "changed": False,
                    "ok": False,
                    "error": "enum-current-failed",
                }
            )
            all_ok = False
            continue
        cur.dmDisplayFrequency = chosen
        cur.dmFields = DM_DISPLAYFREQUENCY
        test_code = int(user32.ChangeDisplaySettingsExW(dev, ctypes.byref(cur), None, CDS_TEST, None))
        if test_code != DISP_CHANGE_SUCCESSFUL:
            results.append(
                {
                    "deviceName": dev,
                    "previousHz": prev_hz,
                    "appliedHz": prev_hz,
                    "changed": False,
                    "ok": False,
                    "code": test_code,
                    "error": "cds-test-failed",
                }
            )
            all_ok = False
            continue
        # 使用 dwFlags=0（动态生效、不写注册表），即便意外断电重启也会自动回到系统原注册表刷新率。
        apply_code = int(user32.ChangeDisplaySettingsExW(dev, ctypes.byref(cur), None, 0, None))
        ok = apply_code == DISP_CHANGE_SUCCESSFUL
        if not ok:
            all_ok = False
        results.append(
            {
                "deviceName": dev,
                "previousHz": prev_hz,
                "appliedHz": chosen if ok else prev_hz,
                "changed": ok,
                "ok": ok,
                "code": apply_code,
            }
        )
    return {"ok": all_ok, "supported": True, "results": results, "displays": probe_displays().get("displays", [])}


def run_keep_awake(interval_sec: float = 25.0) -> int:
    if sys.platform != "win32":
        print(json.dumps({"ok": False, "supported": False, "error": "non-windows"}), flush=True)
        return 1
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.SetThreadExecutionState.argtypes = [wintypes.DWORD]
    kernel32.SetThreadExecutionState.restype = wintypes.DWORD
    flags = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED

    stop_event = threading.Event()

    def _watch_stdin():
        try:
            while True:
                chunk = sys.stdin.read(1)
                if not chunk:
                    break
        except Exception:
            pass
        finally:
            stop_event.set()

    watcher = threading.Thread(target=_watch_stdin, daemon=True)
    watcher.start()

    try:
        kernel32.SetThreadExecutionState(flags)
        print(json.dumps({"ok": True, "pid": os.getpid()}), flush=True)
        while not stop_event.wait(interval_sec):
            kernel32.SetThreadExecutionState(flags)
    finally:
        try:
            kernel32.SetThreadExecutionState(ES_CONTINUOUS)
        except Exception:
            pass
    return 0


def _detect_wake_key(
    now_ts: float,
    pressed: dict[str, bool],
    prev_pressed: dict[str, bool],
    esc_times: list[float],
) -> str | None:
    """纯函数按键检测：支持 2 秒内连按 3 次 Esc、Ctrl+Alt+Space、Ctrl+Alt+F12、Ctrl+Alt+W。"""
    ctrl = bool(pressed.get("ctrl"))
    alt = bool(pressed.get("alt"))
    if ctrl and alt:
        for key, label in (("space", "Ctrl+Alt+Space"), ("f12", "Ctrl+Alt+F12"), ("w", "Ctrl+Alt+W")):
            if pressed.get(key) and not prev_pressed.get(key):
                return label
    if pressed.get("esc") and not prev_pressed.get("esc"):
        esc_times.append(now_ts)
        esc_times[:] = [t for t in esc_times if now_ts - t <= 2.0]
        if len(esc_times) >= 3:
            esc_times.clear()
            return "Esc×3"
    return None


def _sample_keys(user32) -> dict[str, bool]:
    return {
        "ctrl": bool(user32.GetAsyncKeyState(VK_CONTROL) & 0x8000),
        "alt": bool(user32.GetAsyncKeyState(VK_MENU) & 0x8000),
        "esc": bool(user32.GetAsyncKeyState(VK_ESCAPE) & 0x8000),
        "space": bool(user32.GetAsyncKeyState(VK_SPACE) & 0x8000),
        "f12": bool(user32.GetAsyncKeyState(VK_F12) & 0x8000),
        "w": bool(user32.GetAsyncKeyState(VK_W) & 0x8000),
    }


def _init_wake_keys():
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.SetThreadExecutionState.argtypes = [wintypes.DWORD]
    kernel32.SetThreadExecutionState.restype = wintypes.DWORD

    # 任一通道可用即可。按键全为松开状态也是有效采样。
    registered = []
    try:
        user32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
        user32.RegisterHotKey.restype = wintypes.BOOL
        user32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.UnregisterHotKey.restype = wintypes.BOOL
        user32.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
        user32.PeekMessageW.restype = wintypes.BOOL
        for hid, vk in ((1, VK_F12), (2, VK_SPACE)):
            if user32.RegisterHotKey(None, hid, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, vk):
                registered.append(hid)
    except (AttributeError, OSError):
        pass

    try:
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        pressed = _sample_keys(user32)
    except (AttributeError, OSError) as exc:
        if not registered:
            raise RuntimeError("no-wake-input") from exc
        pressed = None
    return user32, kernel32, registered, pressed


def run_virtual_watch(timeout_sec: float = 0.0, fallback_restore: bool = True) -> int:
    """监听全局唤醒键（连按 3 次 Esc / Ctrl+Alt+Space / Ctrl+Alt+F12 / Ctrl+Alt+W）与可选试用超时。"""
    try:
        if sys.platform != "win32":
            raise RuntimeError("non-windows")
        user32, kernel32, registered, prev_pressed = _init_wake_keys()
    except Exception as exc:
        print(json.dumps({"event": "ready", "ok": False, "error": str(exc)}), flush=True)
        return 1
    stop_event = threading.Event()

    def _watch_stdin():
        try:
            while True:
                chunk = sys.stdin.read(1)
                if not chunk:
                    break
        except Exception:
            pass
        finally:
            stop_event.set()

    threading.Thread(target=_watch_stdin, daemon=True).start()

    msg = wintypes.MSG()
    hotkeys = ["Esc×3", "Ctrl+Alt+Space", "Ctrl+Alt+F12", "Ctrl+Alt+W"] if prev_pressed is not None else [
        "Ctrl+Alt+F12" if hid == 1 else "Ctrl+Alt+Space" for hid in registered
    ]
    print(json.dumps({"event": "ready", "ok": True, "pid": os.getpid(),
                      "hotkeys": hotkeys, "timeoutSec": timeout_sec}), flush=True)
    start_ts = time.monotonic()
    last_ka = 0.0
    reason = None
    esc_times: list[float] = []

    try:
        while not stop_event.is_set():
            now_m = time.monotonic()
            if now_m - last_ka >= 20.0:
                kernel32.SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
                last_ka = now_m
            if timeout_sec > 0 and (now_m - start_ts) >= timeout_sec:
                reason = "timeout"
                print(json.dumps({"event": "timeout"}), flush=True)
                break
            while registered and user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, PM_REMOVE):
                if msg.message == WM_HOTKEY:
                    key_name = "Ctrl+Alt+F12" if msg.wParam == 1 else "Ctrl+Alt+Space"
                    reason = "hotkey"
                    print(json.dumps({"event": "hotkey", "key": key_name}), flush=True)
                    break
                if msg.message == WM_QUIT:
                    stop_event.set()
                    break
            if reason:
                break
            if prev_pressed is None:
                time.sleep(0.03)
                continue
            cur_pressed = _sample_keys(user32)
            if now_m - start_ts >= 0.35:
                hit = _detect_wake_key(now_m, cur_pressed, prev_pressed, esc_times)
                if hit:
                    reason = "hotkey"
                    print(json.dumps({"event": "hotkey", "key": hit}, ensure_ascii=False), flush=True)
                    break
            prev_pressed = cur_pressed
            time.sleep(0.03)
    finally:
        for hid in registered:
            try:
                user32.UnregisterHotKey(None, hid)
            except Exception:
                pass
        try:
            kernel32.SetThreadExecutionState(ES_CONTINUOUS)
        except Exception:
            pass

    if fallback_restore:
        # 宿主正常撤销监听会终止子进程。若管道断开，则立即检查是否需要点亮实体屏。
        if reason:
            stop_event.wait(1.5)
        try:
            topo = probe_virtual_topology()
            if topo.get("onlyVirtual"):
                switch_physical_only(None, save_to_database=False)
        except Exception:
            pass
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Yuyu low-power display, virtual-screen & keep-awake helper")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("probe")
    p_set = sub.add_parser("set-refresh")
    p_set.add_argument("--spec", default="")
    p_set.add_argument("--spec-stdin", action="store_true")
    p_ka = sub.add_parser("keep-awake")
    p_ka.add_argument("--interval", type=float, default=25.0)
    sub.add_parser("switch-virtual-only")
    p_phys = sub.add_parser("switch-physical-only")
    p_phys.add_argument("--spec", default="{}")
    p_phys.add_argument("--spec-stdin", action="store_true")
    p_vw = sub.add_parser("virtual-watch")
    p_vw.add_argument("--timeout", type=float, default=0.0)
    p_vw.add_argument("--no-fallback", action="store_true")
    args = parser.parse_args(argv)

    if args.cmd == "probe":
        print(json.dumps(probe_displays(), ensure_ascii=False))
        return 0
    if args.cmd == "set-refresh":
        raw_spec = sys.stdin.read() if args.spec_stdin else args.spec
        spec = json.loads(raw_spec or "{}")
        result = set_refresh(spec if isinstance(spec, dict) else {})
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("ok") else 1
    if args.cmd == "keep-awake":
        return run_keep_awake(max(5.0, min(120.0, float(args.interval))))
    if args.cmd == "switch-virtual-only":
        result = switch_virtual_only()
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("ok") else 1
    if args.cmd == "switch-physical-only":
        raw_spec = sys.stdin.read() if args.spec_stdin else args.spec
        spec = json.loads(raw_spec or "{}")
        saved = spec.get("savedTargets") if isinstance(spec, dict) else None
        save_db = bool(spec.get("saveToDatabase", True)) if isinstance(spec, dict) else True
        result = switch_physical_only(saved, save_to_database=save_db)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result.get("ok") else 1
    if args.cmd == "virtual-watch":
        return run_virtual_watch(
            timeout_sec=max(0.0, float(args.timeout)),
            fallback_restore=not bool(args.no_fallback),
        )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
