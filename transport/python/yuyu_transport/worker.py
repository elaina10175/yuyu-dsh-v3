"""DSH 拥有的纯微信子进程。启动配置走 stdin，凭据不进 argv/日志。"""
from pathlib import Path
import json
import os
import socket
import sys
import threading
import time
from .owner import AccountOwner
from .spool import Spool, STORAGE_LIMIT as _STORAGE_LIMIT, storage_bytes
from .chatset import ChatSet
from .discover import discover_chats
from .database_reader import DatabaseReader
from .wechat_snapshots import WeChatSnapshots
from .windows_uia import WindowsUI, UIBlocked
from .message_evidence import MessageEvidence
from .host_client import HostClient
from .sender import Sender
from .bridge_loop import BridgeLoop
from .build import build_info
from .media import ImageFetcher, MediaStore


_STORAGE_RETRY_SECONDS = 60


def _storage_paused(size, paused):
    return size > 224 * 1024**2 if paused else size >= _STORAGE_LIMIT


def _storage_bytes(data):
    return storage_bytes(str(data / 'transport.sqlite'))


def assert_no_legacy_writer():
    import psutil
    for proc in psutil.process_iter(['pid','name','cmdline']):
        if proc.info['pid'] == os.getpid():
            continue
        name = (proc.info['name'] or '').lower()
        if name not in ('node.exe','python.exe','pythonw.exe','cmd.exe'):
            continue
        args = proc.info['cmdline']
        if args is None:
            raise UIBlocked('writer ownership cannot be established')
        command = ' '.join(args).lower()
        if any(word in command for word in ('wechatauto_bridge.py','restart-bridge.bat','start-bridge.bat')):
            raise UIBlocked('legacy bridge or guardian is active')
    for port in (8787,47821):
        with socket.socket() as sock:
            sock.settimeout(0.1)
            if sock.connect_ex(('127.0.0.1',port)) == 0:
                raise UIBlocked('legacy service port is active')


def main():
    if sys.version_info[:2] != (3,12) or sys.maxsize < 2**32:
        raise RuntimeError('pinned 64-bit Python 3.12 required')
    config = json.loads(sys.stdin.readline())
    if config.get('version') != 1 or config.get('mode') != 'test-private':
        raise ValueError('explicit private-test configuration required')
    # dev.63：从「单个私聊白名单」放宽到「一个聊天一个会话」。
    # peers 可以 0—20 条私聊（0 条 = 纯自动发现），安全底线仍然是账号与代际必须显式给出。
    raw_peers = config.get('peers')
    if not isinstance(raw_peers, list) or len(raw_peers) > 20:
        raise ValueError('private peers must be a list of at most 20')
    if any(p.get('chatType') != 'private' for p in raw_peers):
        raise ValueError('private peers must all be private chats')
    if len({p.get('chatId') for p in raw_peers}) != len(raw_peers):
        raise ValueError('private peers duplicated')
    peers = list(raw_peers)
    group = config.get('testGroup')
    if group is not None:
        if (group.get('chatType') != 'group' or not group.get('chatId','').endswith('@chatroom')
                or group.get('triggerSenderId') not in {p['chatId'] for p in peers}
                or group.get('focusPolicy') != 'background-only'):
            raise ValueError('test group binding invalid')
        peers.append(group)
    # 常规群与测试群并列：都只是「允许采集的聊天」，接话与准入由宿主决定。
    for regular in config.get('groups') or []:
        if (regular.get('chatType') != 'group' or not regular.get('chatId','').endswith('@chatroom')
                or regular.get('focusPolicy') != 'background-only' or regular.get('groupMode') != 'regular'):
            raise ValueError('regular group binding invalid')
        if any(peer.get('chatId') == regular.get('chatId') for peer in peers):
            raise ValueError('regular group duplicated')
        peers.append(regular)
    stop = threading.Event()
    def controls():
        for line in sys.stdin:
            try:
                if json.loads(line).get('type') == 'stop':
                    break
            except (ValueError,AttributeError):
                break
        stop.set()  # 父进程退出或 pipe 关闭同样停止。
    def emit(state):
        print(json.dumps(dict(type='state',state=state),ensure_ascii=False),flush=True)

    log_budget = {'window': 0, 'count': 0}

    def emit_log(level, module, stage, **fields):
        now_sec = int(time.monotonic() // 5)
        if log_budget['window'] != now_sec:
            log_budget['window'] = now_sec
            log_budget['count'] = 0
        if log_budget['count'] >= 40:
            return
        log_budget['count'] += 1
        entry = {'type': 'log', 'at': int(time.time() * 1000), 'level': level, 'module': module, 'stage': stage}
        for key in ('commandId', 'chatType', 'chatId', 'outcome', 'reason', 'detail'):
            val = fields.get(key)
            if isinstance(val, str) and val.strip():
                entry[key] = val.strip()[:160]
        marks = fields.get('marks')
        if isinstance(marks, dict) and marks:
            clean_marks = {}
            for k, v in list(marks.items())[:24]:
                if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
                    clean_marks[k[:48]] = int(v)
            if clean_marks:
                entry['marks'] = clean_marks
        print(json.dumps(entry, ensure_ascii=False), flush=True)
    emit('loading-ui')
    # NumPy/原生 SDK 的模块初始化必须先完成，再让另一线程阻塞读取 stdin。
    # Windows CRT 的输入锁会使扩展模块加载挂住；单独只读启动探针已复现。
    from .windows_uia import ZeroFocusUI as _UI
    ui = _UI()
    threading.Thread(target=controls,daemon=True,name='yuyu-parent-control').start()
    data = Path(config['dataDir']).resolve(); data.mkdir(parents=True,exist_ok=True)
    assert_no_legacy_writer()
    with AccountOwner(config['ownerDir'],config['accountId']) as owner:
        spool = Spool(str(data/'transport.sqlite'),config['accountId'],config['generation'])
        try:
            source = WeChatSnapshots(db_root=config['dbRoot'],account_directory=config['accountDirectory'],account_id=config['accountId'],
                                    generation=config['generation'],keys_file=config['keysFile'],workdir=data/'cache')
            ui.verify_account_pid = source.verify_process_owner
            host = HostClient(config['url'],config['token'],config['accountId'],config['generation'])
            # 采集白名单：配置里的聊天 + 自动发现新增。四处（capture/evidence/reader/loop）
            # 共用同一个实例，保证「发现到的聊天」在所有闸门上一致放行。
            chats = ChatSet(p['chatId'] for p in peers)
            store = MediaStore(data/'media')
            store.sweep()
            fetcher = (ImageFetcher(source, store, ffmpeg=config.get('ffmpegPath'))
                       if config.get('mediaEnabled') is not False else None)
            group_capture = config.get('groupCapture')
            evidence = MessageEvidence(source,chats,group_observer=spool.record_observation if group_capture is not None else None,
                                       source_observation=spool.source_observation,
                                       collected_source=spool.has_collected_source)
            sender = Sender(spool,host,ui,evidence,peers,stop,before_action=assert_no_legacy_writer,
                            verify_group=source.verify_group,verify_proactive_private=source.verify_proactive_private,
                            log=lambda level, stage, **kw: emit_log(level, 'worker.sender', stage, **kw))
            reader = DatabaseReader(source,spool,config['accountId'],chats,test_group=group,media=fetcher,group_capture=group_capture,
                                    group_admission=host.admit_groups if group_capture is not None else None,
                                    active_groups=host.active_groups if group_capture is not None else None,
                                    group_batch_window=host.group_batch_window if group_capture is not None else None)
            discovery_enabled = config.get('discovery') is not False
            loop = BridgeLoop(reader,spool,host,sender,peers,stop,
                              chats=chats,
                              discover=(lambda: discover_chats(source)) if discovery_enabled else None,
                              learn=sender.learn,
                              report=(lambda found: host.request('discover', chats=found)) if discovery_enabled else None)
            loop.initialize()
            # 启动握手：证明宿主连到的是哪一份 transport 代码，以及 owner 何时到手。
            media = {'enabled': fetcher is not None, 'keyReady': bool(fetcher and fetcher.image_key())}
            info = build_info(Path(__file__).resolve().parent.parent)
            try:
                import importlib.metadata as _im
                info['driverVersion'] = _im.version('wechatauto-replica')
            except Exception:
                pass
            hello = {'type': 'hello', 'pid': os.getpid(), 'startedAt': int(time.time() * 1000),
                     'owner': {'held': True, 'acquiredAt': owner.acquired_at},
                     'media': media,
                     'build': info}
            print(json.dumps(hello, ensure_ascii=False), flush=True)
            emit('ready')
            previous, state = None, 'ready'
            last_health_at, last_health_failures = 0.0, -1
            storage_paused = False
            next_compaction = 0.0
            while not stop.is_set():
                try:
                    size = _storage_bytes(data)
                    storage_paused = _storage_paused(size, storage_paused)
                    now_monotonic = time.monotonic()
                    if size * 5 >= _STORAGE_LIMIT * 4 and now_monotonic >= next_compaction:
                        next_compaction = now_monotonic + _STORAGE_RETRY_SECONDS
                        spool.compact_settled_commands(vacuum_threshold_mb=0)
                        size = _storage_bytes(data)
                        storage_paused = _storage_paused(size, storage_paused)
                    state = loop.step(storage_full=storage_paused)
                    if state == 'ready' and loop.chat_failures:
                        state = 'chat-unavailable'
                except Exception as exc:
                    # 状态串只带错误类型与短原因码（宿主只放行 [a-zA-Z:-]），不传堆栈、路径或正文。
                    detail = ''.join(ch if (ch.isalnum() or ch in ':-') else '-' for ch in str(exc)[:60]).strip('-')
                    state = 'blocked:' + type(exc).__name__ + (':' + detail if detail else '')
                if state != previous:
                    emit(state);previous=state
                    if state != 'ready':
                        emit_log('warn' if state.startswith('blocked') or 'unavailable' in state else 'info',
                                 'worker.loop', 'state_change', outcome=state)
                # 每 5 秒一次心跳；失败次数变化时立即补一条，便于区分瞬时与持续故障。
                now = time.time()
                if now - last_health_at >= 5 or (loop.consecutive_read_failures, len(loop.chat_failures)) != last_health_failures:
                    last_health_at, last_health_failures = now, (loop.consecutive_read_failures, len(loop.chat_failures))
                    print(json.dumps(dict(type='health', **loop.health(state)), ensure_ascii=False), flush=True)
                stop.wait(0.1 if state == 'confirmed' else 0.2)
        finally:
            spool.close()
    emit('stopped')


if __name__ == '__main__':
    main()
