"""发送前后比较严格数据库视图；不以输入框状态充当消息证据。"""
import hashlib
import time
import json
from .chatset import ChatSet
from .spool import encoded
from .database_reader import SourceUnavailable
from .capture import source_event_id
from .group_quote import decode_group_row, group_quote_target
from .media import MEDIA_TYPES
from .wechat_pat import PAT_TYPE, decode_pat_row


class MemorySourceInvalid(ValueError):
    """Deterministic invalid or unauthorized memory source proof (never retry)."""


class MessageEvidence:
    def __init__(self, source, allowed_chats, clock=None, window_ms=35000, group_observer=None,
                 source_observation=None, collected_source=None):
        self.source = source
        # allowed_chats 与 capture 共用同一个 ChatSet；自动发现新增的聊天立刻可取证。
        self.allowed = allowed_chats if hasattr(allowed_chats, "add") else ChatSet(allowed_chats)
        self.clock = clock or (lambda:int(time.time()*1000))
        self.window_ms = window_ms
        self.group_observer = group_observer
        self.source_observation = source_observation
        self.collected_source = collected_source

    @staticmethod
    def _table_name(chat_id):
        return 'Msg_' + hashlib.md5(chat_id.encode()).hexdigest()

    @staticmethod
    def _valid_chat_id(chat_id, chat_type):
        if not isinstance(chat_id, str) or not chat_id or len(chat_id) > 128:
            return False
        if any(ord(ch) < 32 or ch in '\r\n\t/\\' for ch in chat_id):
            return False
        if chat_type == 'group':
            return chat_id.endswith('@chatroom') and len(chat_id) > len('@chatroom')
        if chat_type == 'private':
            return not chat_id.endswith('@chatroom')
        return False

    def table(self, chat_id):
        if chat_id not in self.allowed:
            raise ValueError('chat not allowed for evidence')
        return self._table_name(chat_id)

    def _memory_source_table(self, proof):
        chat_id = proof['chatId']
        chat_type = proof['chatType']
        if chat_id in self.allowed:
            return self._table_name(chat_id)
        if not self._valid_chat_id(chat_id, chat_type):
            raise MemorySourceInvalid('invalid memory source chat id')
        if self.collected_source and self.collected_source(proof['sourceEventId']):
            return self._table_name(chat_id)
        raise MemorySourceInvalid('memory source chat not allowed')

    def group_origin_current(self, command, peer):
        """Recalled or edited rows cannot authorize a group reply."""
        cursor = json.loads(command['sourceCursor'])
        shard, local_id = cursor['shard'], cursor['localId']
        if (shard not in self.source.shards() or isinstance(local_id, bool)
                or not isinstance(local_id, int) or local_id <= 0):
            raise SourceUnavailable('group source position unavailable')
        identity = 'wxdb:' + hashlib.sha256(encoded([
            self.source.account_id, self.source.generation, command['chatId'], shard, local_id
        ]).encode()).hexdigest()
        if identity != command['sourceEventId']:
            raise SourceUnavailable('group source event identity mismatch')
        regular = peer.get('groupMode') == 'regular'
        with self.source.open(shard) as conn:
            table = self.table(command['chatId'])
            row = conn.execute('SELECT *,? AS shard FROM "%s" WHERE local_id=?' % table, (shard, local_id)).fetchone()
            if row is None:
                return False
            maps = {shard: {int(r[0]): r[1] for r in conn.execute('SELECT rowid,user_name FROM Name2Id')}}
            if "local_type" in row.keys() and row["local_type"] == PAT_TYPE:
                if not regular:
                    return False
                value = decode_pat_row(self.source, row, maps, chat_id=command['chatId'])
            else:
                value = decode_group_row(self.source, row, maps) if regular else self.source.decode(row, maps)
            observation = self.source_observation(identity) if regular and self.source_observation else None
            if observation and observation.get('isQuote'):
                if not value.get('is_quote'):
                    return False
                target = group_quote_target(conn, table, command['chatId'], self.source, value, maps[shard])
                if observation.get('quotedSourceId') and observation.get('quotedSourceId') != target.get('quotedSourceId'):
                    return False
        if observation and observation.get('disposition') == 'pat':
            if not (value.get('is_pat') is True and value.get('patted_self') is True):
                return False
        if value.get('is_pat') is True:
            if not regular or not self.source_observation or not observation:
                return False
            return (value['type'] == '拍一拍' and value.get('patted_self') is True
                    and observation.get('disposition') == 'pat'
                    and (not observation.get('patFrom') or observation.get('patFrom') == value['sender_username'])
                    and (not observation.get('pattedUser') or observation.get('pattedUser') == value.get('patted_username'))
                    and (observation.get('patTitleHash') is None or observation.get('patTitleHash') == value.get('pat_title_hash', ''))
                    and value['sender_username'] == command['senderId']
                    and int(value['create_time'] * 1000) == command['sentAt']
                    and (value['content'] or '') == (command.get('anchorText') or ''))
        text = value['content']
        # 常规群没有 marker 正文可比，于是把「同一行、同一发送人、同一时间、仍带原生 @、正文未变」当等价证据；
        # 测试群继续要求精确 canary marker，避免历史消息被当成验收。
        prefix_owner = command['senderId'] if regular else peer['triggerSenderId']
        for separator in (':\r\n', ':\n'):
            prefix = prefix_owner + separator
            if text.startswith(prefix):
                text = text[len(prefix):]
                break
        if regular:
            if value['type'] in MEDIA_TYPES:
                if not self.source_observation or not observation or observation.get('disposition') != 'media':
                    return False
                if value['sender_username'] != command['senderId'] or int(value['create_time'] * 1000) != command['sentAt']:
                    return False
                keys = ('accountId', 'generation', 'chatId', 'chatType', 'senderId', 'sentAt', 'sourceCursor')
                return (all(observation.get(key) == command.get(key) for key in keys)
                        and observation.get('sourceType') == value['type']
                        and observation.get('sortSeq') == str(value['sort_seq'])
                        and observation.get('text') == (value['content'] or ''))
            # 常规群的 @ 可能没有 msgsource/atuserlist（source 为空），也可能本来就不是 @
            # （刚聊过之后的续聊）。同一行、同一发送人、同一时间、正文完全一致，已经足以
            # 证明“授权回复的就是这一条”；不能再要求 mentioned_self，否则这类消息会被
            # 误判为 source-changed，回复生成后卡在 transport。
            return (value['type'] == '文本' and value['sender_username'] == command['senderId']
                    and int(value['create_time'] * 1000) == command['sentAt']
                    and text == command['anchorText'])
        return (value['type'] == '文本' and value['sender_username'] == command['senderId'] == peer['triggerSenderId']
                and int(value['create_time'] * 1000) == command['sentAt']
                and value.get('mentioned_self') is True and text == command['anchorText']
                and ''.join(text.split()) == '@羽羽' + peer['triggerText'])

    def private_origin_current(self, command):
        """私聊也要复核源行，不能把群 canary 的能力当成已有私聊保证。

        要求：同分片、同行、同发送人、同时间；媒体比对本机采集时的类型和原始内容。
        源消息被撤回/编辑后 local_id 行会消失或内容变化，这里必须返回 False。
        """
        cursor = json.loads(command['sourceCursor'])
        shard, local_id = cursor['shard'], cursor['localId']
        if (shard not in self.source.shards() or isinstance(local_id, bool)
                or not isinstance(local_id, int) or local_id <= 0):
            raise SourceUnavailable('private source position unavailable')
        identity = 'wxdb:' + hashlib.sha256(encoded([
            self.source.account_id, self.source.generation, command['chatId'], shard, local_id
        ]).encode()).hexdigest()
        if identity != command['sourceEventId']:
            raise SourceUnavailable('private source event identity mismatch')
        # 正文允许乱码变体：历史坏行（GBK 被当 Latin-1）也要能复核通过。
        wanted = self.text_forms(command.get('anchorText') or '')
        with self.source.open(shard) as conn:
            table = self.table(command['chatId'])
            row = conn.execute('SELECT *,? AS shard FROM "%s" WHERE local_id=?' % table, (shard, local_id)).fetchone()
            if row is None:
                return False
            maps = {shard: {int(r[0]): r[1] for r in conn.execute('SELECT rowid,user_name FROM Name2Id')}}
            if "local_type" in row.keys() and row["local_type"] == PAT_TYPE:
                value = decode_pat_row(self.source, row, maps, chat_id=command['chatId'])
            else:
                value = self.source.decode(row, maps)
        if value['sender_username'] != command['senderId']:
            return False
        if int(value['create_time'] * 1000) != command['sentAt']:
            return False
        if value['type'] == '文本':
            observation = self.source_observation(identity) if self.source_observation else None
            return (not observation or observation.get('disposition') not in ('media', 'pat')) and (value['content'] or '') in wanted
        if value['type'] == '拍一拍':
            if not self.source_observation:
                return False
            observation = self.source_observation(identity)
            return (bool(observation)
                    and observation.get('disposition') == 'pat'
                    and value.get('is_pat') is True and value.get('patted_self') is True
                    and value['sender_username'] == command['chatId']
                    and (not observation.get('patFrom') or observation.get('patFrom') == value['sender_username'])
                    and (not observation.get('pattedUser') or observation.get('pattedUser') == value.get('patted_username'))
                    and (observation.get('patTitleHash') is None or observation.get('patTitleHash') == value.get('pat_title_hash', ''))
                    and (value['content'] or '') == (command.get('anchorText') or ''))
        if value['type'] not in MEDIA_TYPES or not self.source_observation:
            return False
        observation = self.source_observation(identity)
        if not observation or observation.get('disposition') != 'media':
            return False
        keys = ('accountId', 'generation', 'chatId', 'chatType', 'senderId', 'sentAt', 'sourceCursor')
        return (all(observation.get(key) == command.get(key) for key in keys)
                and observation.get('sourceType') == value['type']
                and observation.get('sortSeq') == str(value['sort_seq'])
                and observation.get('text') == (value['content'] or ''))

    def memory_sources_current(self, sources):
        """Return the first changed source, using one read-only snapshot per shard."""
        by_shard = {}
        for proof in sources:
            try:
                cursor = json.loads(proof['sourceCursor'])
                shard, local_id = cursor['shard'], cursor['localId']
                if (not isinstance(shard, str) or type(local_id) is not int or local_id <= 0
                        or proof['chatType'] not in ('private', 'group')):
                    raise MemorySourceInvalid('invalid memory source')
                identity = 'wxdb:' + hashlib.sha256(encoded([
                    self.source.account_id, self.source.generation, proof['chatId'], shard, local_id
                ]).encode()).hexdigest()
                if identity != proof['sourceEventId']:
                    raise MemorySourceInvalid('memory source identity mismatch')
                table = self._memory_source_table(proof)
            except MemorySourceInvalid:
                raise
            except (KeyError, TypeError, ValueError) as exc:
                raise MemorySourceInvalid('invalid memory source proof') from exc
            by_shard.setdefault(shard, []).append((local_id, proof, table))
        shards = set(self.source.shards())
        for shard, entries in by_shard.items():
            if shard not in shards:
                raise SourceUnavailable('memory source shard unavailable')
            with self.source.open(shard) as conn:
                maps = {shard: {int(r[0]): r[1] for r in conn.execute('SELECT rowid,user_name FROM Name2Id')}}
                verified_tables = set()
                for local_id, proof, table in entries:
                    if table not in verified_tables:
                        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
                            raise SourceUnavailable('memory source table unavailable')
                        verified_tables.add(table)
                    row = conn.execute('SELECT *,? AS shard FROM "%s" WHERE local_id=?' % table, (shard, local_id)).fetchone()
                    if row is None:
                        return proof['sourceEventId']
                    value = decode_group_row(self.source, row, maps) if proof['chatType'] == 'group' else self.source.decode(row, maps)
                    text = value.get('content') or ''
                    if proof['chatType'] == 'group':
                        for separator in (':\r\n', ':\n'):
                            prefix = proof['senderId'] + separator
                            if text.startswith(prefix):
                                text = text[len(prefix):]
                                break
                    if (value['type'] != '文本' or value['sender_username'] != proof['senderId']
                            or int(value['create_time'] * 1000) != proof['sentAt']
                            or hashlib.sha256(text.encode()).hexdigest() != proof['textHash']):
                        return proof['sourceEventId']
        return None

    def baseline(self, chat_id):
        table = self.table(chat_id); shards = tuple(self.source.shards()); positions = {}
        if not shards:
            raise SourceUnavailable('message shards missing')
        for shard in shards:
            with self.source.open(shard) as conn:
                exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
                positions[shard] = (conn.execute('SELECT max(local_id) FROM "%s"' % table).fetchone()[0] or 0) if exists else 0
        if tuple(self.source.shards()) != shards:
            raise SourceUnavailable('shard set changed during evidence baseline')
        return dict(accountId=self.source.account_id, generation=self.source.generation, chatId=chat_id, at=self.clock(), positions=positions)

    def find(self, command, baseline):
        if not baseline:
            return None
        for key in ('accountId','generation','chatId'):
            if command[key] != baseline[key]:
                raise ValueError('evidence baseline binding mismatch')
        if command['accountId'] != self.source.account_id or command['generation'] != self.source.generation:
            raise ValueError('evidence source binding mismatch')
        table = self.table(command['chatId']); shards = tuple(self.source.shards()); matches = []
        if tuple(baseline['positions']) != shards:
            raise SourceUnavailable('shard set changed after action')
        text = command['text']
        if baseline.get('zeroFocus'):
            # 零焦点 GBK 遇非 BMP 会在点击前拒绝，UTF-16 则只投递 BMP 正文。
            from .zero_focus import strip_non_bmp
            text = strip_non_bmp(text)
            if not text.strip():
                return None
        wanted = self.text_forms(text, legacy_mojibake=False)
        observe_group = self.group_observer is not None and command['chatType'] == 'group'
        for shard in shards:
            with self.source.open(shard) as conn:
                exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
                if not exists:
                    if baseline['positions'][shard]:
                        raise SourceUnavailable('source table disappeared')
                    continue
                sender_filter = (' AND real_sender_id IN (SELECT rowid FROM Name2Id WHERE user_name=?)'
                                 if observe_group else '')
                parameters = (shard, baseline['positions'][shard])
                if observe_group:
                    parameters += (self.source.account_id,)
                rows = conn.execute(f'SELECT *,? AS shard FROM "{table}" WHERE local_id>?{sender_filter} '
                                    'ORDER BY local_id LIMIT 501', parameters).fetchall()
                if len(rows) > 500:
                    raise SourceUnavailable('evidence scan limit reached')
                maps = {shard:{int(r[0]):r[1] for r in conn.execute('SELECT rowid,user_name FROM Name2Id')}}
                for raw in rows:
                    row = self.source.decode(raw, maps)
                    sent = int(row['create_time']*1000)
                    if (row['type']=='文本' and row['sender_username']==self.source.account_id and row['content'] in wanted
                            and baseline['at']-2000 <= sent <= baseline['at']+self.window_ms+2000):
                        identity = source_event_id(self.source.account_id, self.source.generation, command['chatId'], shard, row['local_id'])
                        proof = dict(kind='observed-self-message',accountId=self.source.account_id,generation=self.source.generation,
                                     chatId=command['chatId'],chatType=command['chatType'],text=command['text'],observedText=row['content'],messageId=identity,observedAt=self.clock())
                        matches.append((proof, row, shard, sent))
        if tuple(self.source.shards()) != shards:
            raise SourceUnavailable('shard set changed during evidence scan')
        if len(matches) > 1:
            raise SourceUnavailable('multiple matching self messages; manual reconciliation required')
        if not matches:
            return None
        proof, row, shard, sent = matches[0]
        if observe_group:
            self.group_observer(dict(version=1, accountId=self.source.account_id, generation=self.source.generation,
                                     chatId=command['chatId'], chatType='group', sentAt=sent, sourceId=proof['messageId'],
                                     sourceCursor=encoded(dict(shard=shard,localId=row['local_id'],sortSeq=str(row['sort_seq']))),
                                     shard=shard, localId=row['local_id'], sourceType='文本', senderId=self.source.account_id,
                                     text=row['content'], disposition='self', sortSeq=str(row['sort_seq'])))
        return proof

    @staticmethod
    def text_forms(text, *, legacy_mojibake=True):
        """旧入站锚点可兼容乱码，但出站只能用内容正确的回执确认。"""
        forms = {text}
        # 微信入库时会把正文里的换行折叠掉（发送时按一次回车，整段作为一条消息）。
        # 只按原文比对会让所有多行回复都判 unknown，进而堵住整个会话。这里同时收录：
        # ①仅删换行、保留原有空格（微信实际入库形态，例："第一句 有空格第二句"）；
        # ②删掉所有空白（兜底，防止输入法/复制引入不可见字符）。
        joined = text.replace('\r', '').replace('\n', '')
        if joined:
            forms.add(joined)
        collapsed = ''.join(text.split())
        if collapsed:
            forms.add(collapsed)
        if legacy_mojibake:
            for value in tuple(forms):
                try:
                    forms.add(value.encode('gbk').decode('latin-1'))
                except UnicodeEncodeError:
                    pass
        return forms
