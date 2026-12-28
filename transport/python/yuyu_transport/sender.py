"""有状态的单次动作消费者。UIA 返回值不是发送确认，unknown 不再执行。"""
import time
import sqlite3
from .spool import failure_code
from .windows_uia import UIBlocked, ZeroFocusUI
from .chat_names import norm_chat_name
from .database_reader import SourceUnavailable
from .message_evidence import MemorySourceInvalid

# Must match the host's WeChat session proof ceiling.
MAX_WECHAT_SESSION_SOURCES = 768


class Sender:
    def __init__(self, spool, host, ui, evidence, peers, stop, *, clock=None, ack_seconds=20, before_action=None, verify_group=None,
                 verify_proactive_private=None, log=None):
        self.spool, self.host, self.ui, self.evidence = spool, host, ui, evidence
        self.peers = {p['chatId']:p for p in peers}; self.stop = stop
        # 自动发现出来的聊天不在启动配置里，但仍然要能发。这里按需合成一条最小 peer：
        # 私聊默认 background-only，群默认 regular + background-only（和配置里的常规群同口径）。
        self.discovered = {}
        self.clock = clock or (lambda:int(time.time()*1000))
        self.ack_seconds, self.before_action = ack_seconds, before_action or (lambda:None)
        self.verify_group = verify_group
        self.verify_proactive_private = verify_proactive_private
        self.log = log

    def _log(self, level, stage, **fields):
        if self.log is None:
            return
        try:
            self.log(level, stage, **fields)
        except Exception:
            pass

    def peer_for(self, chat_id):
        """已配置的聊天优先；否则退回自动发现时登记的形状（没有就 None）。"""
        return self.peers.get(chat_id) or self.discovered.get(chat_id)

    def learn(self, chat, display_name=None):
        """把自动发现的聊天补进可发送目标集合（幂等）。"""
        chat_id = chat.get('chatId')
        if not chat_id or chat_id in self.peers or chat_id in self.discovered:
            return
        chat_type = 'group' if chat.get('chatType') == 'group' else 'private'
        name = (display_name or chat.get('displayName') or chat_id)
        self.discovered[chat_id] = {
            'chatId': chat_id, 'chatType': chat_type, 'displayName': name,
            'alias': name, 'focusPolicy': 'background-only',
            'groupMode': 'regular' if chat_type == 'group' else None,
        }

    def _verify_target(self, target):
        if target.get('chatType') == 'group':
            target['verifiedGroupMemberCount'] = self.verify_group(target)
        elif self.verify_proactive_private:
            self.verify_proactive_private(target)
        name = norm_chat_name(target.get('displayName'))
        registered = self.peer_for(target['chatId'])
        if not registered or registered.get('displayName') != target.get('displayName'):
            raise UIBlocked('target profile ID mismatch')
        if not name or any(
            uid != target['chatId'] and norm_chat_name(other.get('displayName')) == name
            for registry in (self.peers, self.discovered) for uid, other in registry.items()
        ):
            raise UIBlocked('target profile ID mismatch')

    def reconcile(self):
        # 进程内意外（例：源库瞬时 locked）可能把命令留在 executing：它既不会被重试，
        # 又会因为 begin() 的全局单飞检查挡住之后所有发送。租约已过就只核对证据、绝不重发。
        now = self.clock()
        for command in self.spool.stale_executing(now):
            proof = None
            try:
                proof = self.evidence.find(command, self.spool.attempt(command['commandId']))
            except Exception:
                proof = None
            # 动作可能已经发生。无证据时保持 unknown，之后还能继续核对，
            # 并与宿主执行租约超时后的状态一致。
            self.spool.complete(command['commandId'], 'confirmed' if proof else 'unknown', proof)
        for command in self.spool.unknown_commands():
            if self.stop.is_set():
                return
            try:
                proof = self.evidence.find(command, self.spool.attempt(command['commandId']))
            except Exception:
                continue
            if proof:
                self.spool.complete(command['commandId'], 'confirmed', proof)
        # 核对不出证据、又早已过期的 unknown，必须放行，否则它会把整个会话永久挡住。
        self.spool.expire_stale_unknown(self.clock())

    def defer_before_action(self, command, reason='draft-busy', delay_ms=5000):
        """在未执行动作前把命令交还宿主按会话延后重排，立刻释放全局单飞锁且不作废回复。"""
        try:
            res = self.host.request(
                'defer',
                commandId=command['commandId'],
                leaseId=command['leaseId'],
                reason=reason,
                delayMs=delay_ms,
            )
        except Exception as exc:
            # 兼容旧宿主或未实现 /defer 路由的最小测试桩：退回永久失败以防锁死全局队列 30s。
            status = getattr(exc, 'status', None)
            if status in (404, 400) or isinstance(exc, (ValueError, KeyError, TypeError)):
                self.fail_permanent(command, 'blocked:' + reason)
                return 'blocked:' + reason
            # 409（草稿等待期间原消息已被撤回/取消/换租约）或 503/超时：
            # 此时从未调用 /executing 或 spool.begin()，释放本地未执行的 received 行，
            # 避免残留幽灵行在后续以 blocked:begin-chat-busy 连杀同会话新回复。
            try:
                self.spool.release_deferred(command['commandId'], command['leaseId'])
            except Exception:
                pass
            return 'blocked:' + reason
        if isinstance(res, dict) and res.get('deferred') is True:
            self.spool.release_deferred(command['commandId'], command['leaseId'])
            return 'deferred:' + reason
        if isinstance(res, dict) and res.get('expired') is True:
            self.spool.abort(command['commandId'], state='expired')
            return 'blocked:expired'
        self.fail_permanent(command, 'blocked:' + reason)
        return 'blocked:' + reason

    def fail_permanent(self, command, code, evidence=None):
        """把永久性阻塞收尾成 failed，避免 received 命令堵住同会话后续消息。"""
        self.spool.abort(command['commandId'], evidence=evidence, code=code)
        try:
            self.host.request('receipts', receipt=dict(
                commandId=command['commandId'], leaseId=command['leaseId'], status='failed', evidence=evidence, **failure_code(code)))
        except Exception:
            pass

    def _fail_before_click(self, command, code, proof=None):
        receipt = self.spool.complete(command['commandId'], 'failed', proof, code=code)
        try:
            self.host.request('receipts', receipt=receipt)
        except Exception:
            pass  # durable receipt is retried by pump_receipts
        return code

    def check_memory_sources(self, command, sources, *, executing=False):
        if not sources:
            return False
        changed = self.evidence.memory_sources_current(sources)
        if not changed:
            return False
        proof = dict(kind='changed-memory-source', sourceEventId=changed)
        if executing:
            self._fail_before_click(command, 'blocked:memory-source-changed', proof)
        else:
            self.fail_permanent(command, 'blocked:memory-source-changed', proof)
        return True

    def _retry_source_check(self, command, check):
        # Snapshot reads can race a WeChat write. Retry only the read, before any send action.
        for attempt in range(3):
            try:
                return check()
            except (SourceUnavailable, sqlite3.OperationalError):
                deadline = min(command['leaseUntil'], command['expiresAt'])
                if attempt == 2 or self.clock() + 150 >= deadline or self.stop.wait(0.15):
                    raise

    def process(self, command):
        try:
            start = time.perf_counter_ns()
        except Exception:
            start = None
        marks = {}

        def mark(stage):
            if start is not None:
                try:
                    marks[stage] = (time.perf_counter_ns() - start) // 1_000_000
                except Exception:
                    pass

        outcome = 'error'
        try:
            outcome = self._process(command, mark)
            return outcome
        finally:
            finish = getattr(self.ui, 'finish_attempt', None)
            if callable(finish):
                try:
                    finish(tail=0.0)
                except Exception:
                    pass
            if marks:
                try:
                    self.spool.record_delivery_timing(command, outcome, marks, self.clock())
                except Exception:
                    # A diagnostic write must never change the delivery outcome or cause a retry.
                    pass
                level = 'info' if outcome == 'confirmed' else 'warn'
                self._log(
                    level,
                    'delivery_finish',
                    commandId=command.get('commandId'),
                    chatType=command.get('chatType'),
                    chatId=command.get('chatId'),
                    outcome=outcome,
                    marks=marks,
                )

    def _process(self, command, mark):
        is_proactive = (command.get('proactiveOrigin') is True
                        and str(command.get('sourceEventId', '')).startswith('proactive:'))
        peer = self.peer_for(command.get('chatId'))
        if not peer or command.get('chatType') != peer.get('chatType','private'):
            raise ValueError('command target not allowed')
        state = self.spool.accept_command(command, self.clock())
        if state != 'received' or self.stop.is_set():
            return state
        mark('accepted')
        try:
            self.before_action()
            if is_proactive and (command['focusPolicy'] != 'background-only'
                                 or command.get('senderId') != command['accountId']):
                raise UIBlocked('invalid proactive delivery policy')
            sources = command.get('memorySources', [])
            if not isinstance(sources, list) or len(sources) > MAX_WECHAT_SESSION_SOURCES:
                raise MemorySourceInvalid('invalid memory source proofs')
            if self.check_memory_sources(command, sources):
                return 'blocked:memory-source-changed'
            mark('initialMemoryChecked')
            # 常规群没有固定的 triggerSenderId，用本条消息的发送人做成员核对对象。
            target = dict(peer, chatType=command['chatType'], anchorText=command.get('anchorText'),
                          triggerSenderId=peer.get('triggerSenderId') or command.get('senderId'))
            target.pop('proactiveOrigin', None)
            if is_proactive:
                target.update(triggerSenderId=command['accountId'], proactiveOrigin=True)
            group = target.get('chatType') == 'group'
            if group and (not self.verify_group or command['focusPolicy'] != 'background-only'):
                raise UIBlocked('test group identity could not be verified')
            self._verify_target(target)
            if group:
                if not is_proactive and not self.evidence.group_origin_current(command, target):
                    raise UIBlocked('test group source message was recalled or changed')
            elif not is_proactive and command.get('sourceCursor') and not self.evidence.private_origin_current(command):
                # 私聊也要在「动手之前」复核源行，不能等打完字才发现被撤回。
                # 真机事故：用户在私聊发了「好的」又秒撤回，源行被原地改成 revokemsg；
                # 我们直到 write() 之后才发现，于是留下一条 unknown，把整个会话堵了 8 分钟。
                # 老版本入队、没有 sourceCursor 的命令走兼容分支（租约内自然排空）。
                raise UIBlocked('private source message was recalled or changed')
            mark('initialSourceChecked')
            self.ui.prepare(command['accountId'], target, command['focusPolicy'])
            mark('chatPrepared')
            baseline = self.evidence.baseline(command['chatId'])
            deferred = isinstance(self.ui, ZeroFocusUI)
            if deferred:
                baseline['zeroFocus'] = True
            mark('baselineReady')
        except MemorySourceInvalid as exc:
            self._log(
                'warn',
                'check_memory_sources',
                commandId=command.get('commandId'),
                chatType=command.get('chatType'),
                chatId=command.get('chatId'),
                outcome='blocked:memory-source-invalid',
                reason=str(exc),
            )
            self.fail_permanent(command, 'blocked:memory-source-invalid')
            return 'blocked:memory-source-invalid'
        except (UIBlocked, SourceUnavailable) as exc:
            # 只暴露适配器固定诊断，不把 SDK 路径、正文或凭据写入公共状态。
            reasons={'profile identity unavailable or ambiguous':'profile-unavailable','logged-in account mismatch':'account-mismatch',
                     'close existing WeChat dialog first':'dialog-open','WeChat UIA tree unavailable':'uia-unavailable',
                     'WeChat foreground unavailable':'foreground-unavailable','draft is not known empty':'draft-busy',
                     'foreground fullscreen blocks focus change':'fullscreen','target profile ID mismatch':'target-mismatch',
                     'test group must be open in foreground':'group-not-open',
                     'test group window could not be verified':'group-window-unverified',
                     'test group chat could not be opened':'group-chat-unavailable',
                     'private chat could not be opened':'private-chat-unavailable',
                     'private chat window could not be verified':'private-chat-unverified',
                     'zero focus channel unavailable':'uia-unavailable',
                     'test group chat anchor unavailable':'group-anchor-unavailable',
                     'wechat foreground unavailable':'foreground-unavailable',
                     'wechat popup open':'popup-open',
                     'test group identity changed or ambiguous':'target-mismatch',
                     'test group membership changed':'target-mismatch',
                     'proactive target identity changed or ambiguous':'target-mismatch',
                     'test group source message was recalled or changed':'group-source-changed',
                     'private source message was recalled or changed':'source-changed'}
            code = 'blocked:'+reasons.get(str(exc),'source-unavailable' if isinstance(exc,SourceUnavailable) else 'ui-guard')
            self._log(
                'warn',
                'pre_send_guard',
                commandId=command.get('commandId'),
                chatType=command.get('chatType'),
                chatId=command.get('chatId'),
                outcome=code,
                reason=str(exc),
            )
            # 输入框有用户草稿：按会话软挂起（退回宿主延后重排并释放全局单飞锁），
            # 其他聊天立即可发，本会话等用户清空/发出草稿后自动补发；不直接作废回复。
            if code == 'blocked:draft-busy':
                return self.defer_before_action(command, 'draft-busy', delay_ms=5000)
            # 源消息已撤回/改动或目标成员已变化：直接失败收尾释放租约，避免锁死出站队列。
            if code in ('blocked:group-source-changed', 'blocked:source-changed', 'blocked:target-mismatch'):
                proof = (dict(kind='changed-memory-source', sourceEventId=command['sourceEventId'])
                         if code != 'blocked:target-mismatch' and command.get('sourceEventId') else None)
                self.fail_permanent(command, code, proof)
            return code
        except Exception as exc:
            # 单条命令出错不能把整条桥挂成 blocked：给固定诊断码，下一轮继续。
            code = type(exc).__name__ if type(exc).__name__.isalnum() else 'error'
            return 'blocked:sender-'+code.lower()
        if self.stop.is_set():
            return 'stopped'
        authorized = self.host.request('executing',commandId=command['commandId'],leaseId=command['leaseId'])
        if authorized.get('cancelled') is True or authorized.get('executing') is False:
            code = 'blocked:proactive-cancelled' if is_proactive else 'cancelled-before-executing'
            self.fail_permanent(command, code)
            return code
        authorization = {k:authorized[k] for k in ('commandId','leaseId','executing')}
        try:
            self.spool.begin(command['commandId'], authorization, self.clock(), attempt=baseline)
            mark('executionAuthorized')
        except ValueError as exc:
            # host 已进入 executing，但 begin 拒绝了这条命令（常见：同会话前一条
            # unknown/received 还堵着）。不主动收尾的话，host 会卡到租约过期，
            # transport 的 received 也会继续阻塞后面的消息。
            reason = 'chat-busy' if 'chat blocked' in str(exc) else 'rejected'
            self.fail_permanent(command, 'blocked:begin-' + reason)
            return 'blocked:begin-' + reason
        expires = min(command['leaseUntil'], command['expiresAt'])
        proof = None

        def authorization_error():
            if self.stop.is_set():
                return 'stopped'
            if self.clock() >= expires:
                return 'blocked:expired'

        def before_click():
            nonlocal proof
            mark('beforeClickStart')
            try:
                reason = authorization_error()
                if reason:
                    return reason
                self.before_action()
                if deferred:
                    self._verify_target(target)
                if sources:
                    changed = self._retry_source_check(command, lambda: self.evidence.memory_sources_current(sources))
                    if changed:
                        proof = dict(kind='changed-memory-source', sourceEventId=changed)
                        return 'blocked:memory-source-changed'
                mark('finalMemoryChecked')
                if not is_proactive and (group or command.get('sourceCursor')):
                    def current():
                        if group:
                            return self.evidence.group_origin_current(command, target)
                        return self.evidence.private_origin_current(command)
                    if not self._retry_source_check(command, current):
                        if command.get('sourceEventId'):
                            proof = dict(kind='changed-memory-source', sourceEventId=command['sourceEventId'])
                        return 'blocked:group-source-changed' if group else 'blocked:source-changed'
                mark('finalSourceChecked')
                if deferred and not authorization_error():
                    try:
                        if hasattr(self.host, 'verify_executing'):
                            result = self.host.verify_executing(command['commandId'], command['leaseId'])
                        else:
                            result = self.host.request('executing', commandId=command['commandId'],
                                                       leaseId=command['leaseId'], recheck=True)
                        if result.get('executing') is False or result.get('cancelled') is True:
                            return 'blocked:proactive-cancelled' if is_proactive else 'blocked:authorization-revoked'
                        if result.get('executing') is not True:
                            return 'blocked:host-unavailable'
                        mark('verifyExecutingDone')
                    except Exception:
                        return authorization_error() or 'blocked:host-unavailable'
                return authorization_error()
            except MemorySourceInvalid as exc:
                self._log(
                    'warn',
                    'before_click',
                    commandId=command.get('commandId'),
                    chatType=command.get('chatType'),
                    chatId=command.get('chatId'),
                    outcome='blocked:memory-source-invalid',
                    reason=str(exc),
                )
                return 'blocked:memory-source-invalid'
            except (UIBlocked, SourceUnavailable, sqlite3.OperationalError) as exc:
                if str(exc) in ('target profile ID mismatch', 'proactive target identity changed or ambiguous',
                                'test group identity changed or ambiguous', 'test group membership changed'):
                    return 'blocked:target-mismatch'
                self._log(
                    'warn',
                    'before_click',
                    commandId=command.get('commandId'),
                    chatType=command.get('chatType'),
                    chatId=command.get('chatId'),
                    outcome='blocked:source-unavailable',
                    reason=str(exc),
                )
                return authorization_error() or 'blocked:source-unavailable'
            except Exception as exc:
                self._log(
                    'warn',
                    'before_click',
                    commandId=command.get('commandId'),
                    chatType=command.get('chatType'),
                    chatId=command.get('chatId'),
                    outcome='blocked:pre-send',
                    reason=type(exc).__name__,
                )
                return 'blocked:pre-send'

        try:
            reason = authorization_error()
            if not reason:
                if self._retry_source_check(command, lambda: self.check_memory_sources(command, sources, executing=True)):
                    return 'blocked:memory-source-changed'
                mark('executionMemoryChecked')
                self.ui.write(command['text'])
                reason = authorization_error() if deferred else before_click()
        except MemorySourceInvalid as exc:
            self._log(
                'warn',
                'executing_memory_check',
                commandId=command.get('commandId'),
                chatType=command.get('chatType'),
                chatId=command.get('chatId'),
                outcome='blocked:memory-source-invalid',
                reason=str(exc),
            )
            reason = 'blocked:memory-source-invalid'
        except Exception as exc:
            reason = ('blocked:source-unavailable' if isinstance(exc, (SourceUnavailable, sqlite3.OperationalError))
                      else 'blocked:pre-send')
            self._log(
                'warn',
                'executing_write',
                commandId=command.get('commandId'),
                chatType=command.get('chatType'),
                chatId=command.get('chatId'),
                outcome=reason,
                reason=str(exc) if isinstance(exc, (SourceUnavailable, sqlite3.OperationalError)) else type(exc).__name__,
            )
        if reason:
            return self._fail_before_click(command, reason, proof)
        try:
            options = dict(before_click=before_click, authorization_error=authorization_error,
                           max_typing_seconds=max(0, expires - self.clock()) / 1000) if deferred else {}
            self.ui.commit(mark=mark, **options)
        except UIBlocked as exc:
            text = str(exc).lower()
            if text.startswith('zero focus send failed'):
                reason = '-'.join(text.partition(':')[2].strip().replace('_', '-').split())
                if reason in {
                    'stopped', 'blocked:expired', 'blocked:authorization-revoked', 'blocked:host-unavailable',
                    'blocked:proactive-cancelled', 'blocked:source-unavailable', 'blocked:pre-send',
                    'blocked:target-mismatch', 'blocked:memory-source-changed', 'blocked:memory-source-invalid',
                    'blocked:source-changed', 'blocked:group-source-changed',
                }:
                    return self._fail_before_click(command, reason, proof)
                if reason in {
                    'pre-click-error', 'window-changed',
                    'input-unreadable', 'encoding-unverified', 'draft-mismatch', 'chat-mismatch',
                    'chat-not-found', 'no-input-field', 'no-send-button', 'input-not-empty',
                    'tree-not-ready', 'gbk-unsupported', 'uipi-denied',
                    'need-switch', 'no-window', 'minimized', 'empty', 'empty-after-sanitize',
                }:
                    return self._fail_before_click(command, 'blocked:zero-' + reason)
            # 可能残留输入或已经点击，只核对数据库回执。
        except Exception:
            # 打字或点击可能已经发生；只核对数据库，绝不在这里再次调用动作。
            pass
        mark('confirmationStarted')
        deadline = time.monotonic() + self.ack_seconds
        while True:
            try:
                proof = self.evidence.find(command, baseline)
                if proof:
                    mark('confirmed')
                    self.spool.complete(command['commandId'],'confirmed',proof)
                    return 'confirmed'
            except Exception:
                # 源库瞬时 locked、行内容异常等都不能让命令停在这里：留成 executing
                # 会触发 begin() 的全局单飞检查，把之后所有发送一起挡死。
                pass
            if self.stop.is_set() or time.monotonic() >= deadline:
                break
            self.stop.wait(0.15)
        self.spool.complete(command['commandId'],'unknown')
        return 'unknown'
