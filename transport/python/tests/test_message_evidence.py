from pathlib import Path
from contextlib import closing
import sqlite3
import tempfile
import unittest
import hashlib
import json
from test_database_reader import FixtureSource,CHAT,TABLE
from yuyu_transport.message_evidence import MemorySourceInvalid, MessageEvidence
from yuyu_transport.database_reader import SourceUnavailable
from yuyu_transport.spool import encoded
from yuyu_transport.wechat_snapshots import mentions_account


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='yuyu-proof-')
        self.root=Path(self.temp.name);self.source=FixtureSource(self.root)
        self.evidence=MessageEvidence(self.source,[CHAT],clock=lambda:1000000)
        self.command=dict(accountId='fixture-account',generation='epoch-a',chatId=CHAT,chatType='private',text='真实解码证明')
    def tearDown(self):
        self.temp.cleanup()
    def insert(self,identity,sender='fixture-account',text='真实解码证明',sent=1000,kind=1):
        db=sqlite3.connect(self.root/'shard-a.db')
        try:
            db.execute('INSERT OR REPLACE INTO Name2Id(rowid,user_name) VALUES (2,?)',(sender,))
            db.execute('INSERT INTO "%s" VALUES (?,?,2,?,?,NULL,NULL,NULL,?,?)'%TABLE,(identity,kind,sent,text,identity,identity))
            db.commit()
        finally:
            db.close()
    def test_old_identical_message_cannot_confirm_new_action(self):
        self.insert(1);baseline=self.evidence.baseline(CHAT)
        self.assertIsNone(self.evidence.find(self.command,baseline))
        self.insert(2)
        proof=self.evidence.find(self.command,baseline)
        self.assertEqual(proof['text'],self.command['text']);self.assertTrue(proof['messageId'].startswith('wxdb:'))
    def test_only_zero_focus_matches_sanitized_body(self):
        command = dict(self.command, text='晚🫠安')
        baseline = self.evidence.baseline(CHAT)
        self.insert(1, text='晚安', sent=1023)
        self.assertIsNone(self.evidence.find(command, baseline))
        proof = self.evidence.find(command, dict(baseline, zeroFocus=True))
        self.assertEqual(proof['observedText'], '晚安')
        self.assertEqual(proof['text'], command['text'])

    def test_multiline_reply_is_confirmed_after_wechat_folds_newlines(self):
        # 微信把多行正文折叠成一行入库；证据比对必须认得出这是同一句话。
        command = dict(self.command, text='第一句\n第二句')
        baseline = self.evidence.baseline(CHAT)
        self.insert(1, text='第一句第二句')
        proof = self.evidence.find(command, baseline)
        self.assertIsNotNone(proof)
        self.assertEqual(proof['text'], command['text'])

    def test_multiline_reply_keeps_spaces_when_wechat_drops_newlines(self):
        # 微信只删换行，不会删句中普通空格；只做「去所有空白」会漏掉这种真实形态。
        command = dict(self.command, text='第一句 还有空格\n第二句')
        baseline = self.evidence.baseline(CHAT)
        self.insert(1, text='第一句 还有空格第二句')
        proof = self.evidence.find(command, baseline)
        self.assertIsNotNone(proof)
        self.assertEqual(proof['text'], command['text'])

    def test_wrong_sender_body_media_or_time_is_not_evidence(self):
        for changes in [dict(sender='friend-a'),dict(text='别的内容'),dict(sent=900),dict(kind=3)]:
            with self.subTest(changes=changes):
                baseline=self.evidence.baseline(CHAT)
                count=sum(baseline['positions'].values())+1
                self.insert(count,**changes)
                self.assertIsNone(self.evidence.find(self.command,baseline))
    def test_gbk_mojibake_does_not_confirm_sent_text(self):
        baseline = self.evidence.baseline(CHAT)
        self.insert(1, text=self.command['text'].encode('gbk').decode('latin-1'))
        self.assertIsNone(self.evidence.find(self.command, baseline))
    def test_ambiguous_duplicate_and_changed_shards_fail_closed(self):
        baseline=self.evidence.baseline(CHAT);self.insert(1);self.insert(2)
        with self.assertRaises(SourceUnavailable):self.evidence.find(self.command,baseline)
        self.source.files.append('new-shard.db')
        with self.assertRaises(SourceUnavailable):self.evidence.find(self.command,baseline)
    def test_cross_account_baseline_is_rejected(self):
        baseline=self.evidence.baseline(CHAT)
        with self.assertRaises(ValueError):self.evidence.find(dict(self.command,generation='other'),baseline)

    def test_recalled_group_source_cannot_be_replaced_by_identical_visible_text(self):
        text = "@羽羽 羽羽群聊联调6048"
        self.insert(1, sender="friend-a", text="friend-a:\n" + text)
        original_decode = self.source.decode
        def decode(row, maps):
            value = original_decode(row, maps)
            value["mentioned_self"] = mentions_account(row["source"], "fixture-account")
            return value
        self.source.decode = decode
        db = sqlite3.connect(self.root / "shard-a.db")
        db.execute('UPDATE "%s" SET source=? WHERE local_id=1' % TABLE,
                   ("<msgsource><atuserlist>fixture-account</atuserlist></msgsource>",))
        db.commit()
        event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", CHAT, "shard-a.db", 1]).encode()).hexdigest()
        command = dict(self.command, sourceEventId=event, sourceCursor=json.dumps(dict(shard="shard-a.db", localId=1)),
                       senderId="friend-a", sentAt=1000000, anchorText=text)
        peer = dict(triggerSenderId="friend-a", triggerText="羽羽群聊联调6048")
        self.assertTrue(self.evidence.group_origin_current(command, peer))
        db.execute('UPDATE "%s" SET local_type=10000,message_content=? WHERE local_id=1' % TABLE, ("message recalled",))
        db.commit()
        self.insert(2, sender="friend-a", text="friend-a:\n" + text)
        self.assertFalse(self.evidence.group_origin_current(command, peer))
        db.close()

    def test_regular_group_source_matches_ordinary_text_without_marker(self):
        text = "今天谁有空，帮我看下这个"
        original_decode = self.source.decode
        def decode(row, maps):
            value = original_decode(row, maps)
            value["mentioned_self"] = mentions_account(row["source"], "fixture-account")
            return value
        self.source.decode = decode
        db = sqlite3.connect(self.root / "shard-a.db")
        db.execute('INSERT OR REPLACE INTO Name2Id(rowid,user_name) VALUES (2,?)', ("friend-a",))
        db.execute('INSERT INTO "%s" VALUES (1,1,2,?,?,NULL,NULL,NULL,?,?)' % TABLE,
                   (1000, "friend-a:\n" + text, "a", "a"))
        db.execute('UPDATE "%s" SET source=? WHERE local_id=1' % TABLE,
                   ("<msgsource><atuserlist>fixture-account</atuserlist></msgsource>",))
        db.commit()
        db.close()
        event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", CHAT, "shard-a.db", 1]).encode()).hexdigest()
        command = dict(self.command, sourceEventId=event, sourceCursor=json.dumps(dict(shard="shard-a.db", localId=1)),
                       senderId="friend-a", sentAt=1000000, anchorText=text)
        peer = dict(chatId=CHAT, chatType="group", groupMode="regular")
        self.assertTrue(self.evidence.group_origin_current(command, peer))
        # 编辑过的正文不再是同一句，必须拒绝。
        db = sqlite3.connect(self.root / "shard-a.db")
        db.execute('UPDATE "%s" SET message_content=? WHERE local_id=1' % TABLE, ("friend-a:\n" + text + "（已改）",))
        db.commit()
        db.close()
        self.assertFalse(self.evidence.group_origin_current(command, peer))

    def test_regular_group_without_mention_xml_is_allowed(self):
        # 真实群消息可能没有 msgsource（source 为空），decode 后 mentioned_self=False；
        # 只要同一行、发送人、时间、正文一致，就必须允许发送，不能判 source-changed。
        text = "@羽羽\u2005宝宝好了吗"
        self.insert(1, sender="friend-a", text="friend-a:\n" + text, sent=1000)
        event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", CHAT, "shard-a.db", 1]).encode()).hexdigest()
        command = dict(self.command, sourceEventId=event,
                       sourceCursor=json.dumps(dict(shard="shard-a.db", localId=1)),
                       senderId="friend-a", sentAt=1000000, anchorText=text)
        peer = dict(chatId=CHAT, chatType="group", groupMode="regular")
        self.assertTrue(self.evidence.group_origin_current(command, peer))

    def _private_command(self, local_id=1, text="在吗，帮我看个东西"):
        event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", CHAT, "shard-a.db", local_id]).encode()).hexdigest()
        return dict(self.command, sourceEventId=event,
                    sourceCursor=json.dumps(dict(shard="shard-a.db", localId=local_id)),
                    senderId="friend-a", sentAt=1000000, anchorText=text)

    def test_private_source_still_valid_ok_and_recalled_false(self):
        """H3 第 6 项：私聊也要复核源行，不能只靠群 canary 的能力。"""
        text = "在吗，帮我看个东西"
        self.insert(1, sender="friend-a", text=text, sent=1000)
        command = self._private_command(1, text)
        self.assertTrue(self.evidence.private_origin_current(command))
        # 撤回：源行还在但被换成系统提示，或整行消失，都必须拒绝
        db = sqlite3.connect(self.root / "shard-a.db")
        db.execute('UPDATE "%s" SET local_type=10000,message_content=? WHERE local_id=1' % TABLE, ("message recalled",))
        db.commit()
        db.close()
        self.assertFalse(self.evidence.private_origin_current(command))

    def test_private_media_rechecks_original_observation_before_send(self):
        content = '<img md5="fixture" />'
        for kind, source_type, placeholder in [(3, '图片', '[图片]'), (47, '动画表情', '[表情]')]:
            with self.subTest(source_type=source_type):
                self.insert(kind, sender='friend-a', text=content, kind=kind)
                command = self._private_command(kind, placeholder)
                original_decode = self.source.decode

                def decode(row, maps):
                    value = original_decode(row, maps)
                    if row['local_type'] == kind:
                        value['type'] = source_type
                    return value

                self.source.decode = decode
                try:
                    observation = {key: command[key] for key in
                                   ('accountId', 'generation', 'chatId', 'chatType', 'senderId', 'sentAt', 'sourceCursor')}
                    observation.update(disposition='media', sourceType=source_type, sortSeq=str(kind), text=content)
                    self.assertFalse(self.evidence.private_origin_current(command))
                    self.evidence.source_observation = lambda event_id: observation if event_id == command['sourceEventId'] else None
                    self.assertTrue(self.evidence.private_origin_current(command))
                    with closing(sqlite3.connect(self.root / 'shard-a.db')) as db:
                        db.execute('UPDATE "%s" SET message_content=? WHERE local_id=?' % TABLE, ('<img md5="changed" />', kind))
                        db.commit()
                        self.assertFalse(self.evidence.private_origin_current(command))
                        db.execute('UPDATE "%s" SET local_type=1,message_content=? WHERE local_id=?' % TABLE, (placeholder, kind))
                        db.commit()
                        self.assertFalse(self.evidence.private_origin_current(command))
                finally:
                    self.source.decode = original_decode
                    self.evidence.source_observation = None

    def test_memory_sources_compare_original_rows_without_echoing_text(self):
        text = "一条合成群消息"
        self.insert(1, sender="friend-a", text="friend-a:\n" + text)
        self.insert(2, sender="friend-a", text="保持当前")
        old = self._private_command(1)
        old.update(chatType='group', textHash=hashlib.sha256(text.encode()).hexdigest())
        old.pop('anchorText')
        current = self._private_command(2)
        current['textHash'] = hashlib.sha256("保持当前".encode()).hexdigest()
        self.assertIsNone(self.evidence.memory_sources_current([old, current]))
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db:
            db.execute('UPDATE "%s" SET message_content=? WHERE local_id=1' % TABLE, ("friend-a:\n编辑后",))
            db.commit()
        self.assertEqual(self.evidence.memory_sources_current([old, current]), old['sourceEventId'])
        with self.assertRaises(MemorySourceInvalid):
            self.evidence.memory_sources_current([dict(old, sourceEventId='wxdb:forged')])

    def test_private_source_edited_body_or_sender_is_rejected(self):
        text = "在吗，帮我看个东西"
        self.insert(1, sender="friend-a", text=text, sent=1000)
        command = self._private_command(1, text)
        self.assertTrue(self.evidence.private_origin_current(command))
        for changes, sql in [
            ("改正文", 'UPDATE "%s" SET message_content=? WHERE local_id=1' % TABLE),
            ("换发送人", 'UPDATE "%s" SET real_sender_id=2 WHERE local_id=1' % TABLE),
        ]:
            with self.subTest(changes=changes):
                db = sqlite3.connect(self.root / "shard-a.db")
                if changes == "改正文":
                    db.execute(sql, (text + "（已改）",))
                else:
                    db.execute('INSERT OR REPLACE INTO Name2Id(rowid,user_name) VALUES (2,?)', ("someone-else",))
                    db.execute(sql)
                db.commit()
                db.close()
                self.assertFalse(self.evidence.private_origin_current(command))
                # 复原，跑下一个分支
                db = sqlite3.connect(self.root / "shard-a.db")
                db.execute('UPDATE "%s" SET message_content=?,real_sender_id=1 WHERE local_id=1' % TABLE, (text,))
                db.commit()
                db.close()

    def test_private_source_identity_mismatch_fails_closed(self):
        text = "在吗，帮我看个东西"
        self.insert(1, sender="friend-a", text=text, sent=1000)
        command = self._private_command(1, text)
        wrong = dict(command, sourceEventId="wxdb:" + "0" * 64)
        with self.assertRaises(SourceUnavailable):
            self.evidence.private_origin_current(wrong)

    def test_group_and_private_pat_origin_verification_and_fail_closed(self):
        from test_database_reader import create_table_for
        from yuyu_transport.wechat_pat import PAT_TYPE
        def pat_xml(from_u=CHAT, patted_u="fixture-account", chat_u=CHAT, title="好友 拍了拍 我"):
            return (f'<?xml version="1.0"?><msg><appmsg><type>62</type><title>{title}</title>'
                    f'<patinfo><fromusername>{from_u}</fromusername><chatusername>{chat_u}</chatusername>'
                    f'<pattedusername>{patted_u}</pattedusername></patinfo></appmsg></msg>')
        grp = "pat-group@chatroom"
        grp_table = create_table_for(self.root / "shard-a.db", grp)
        self.evidence.allowed.add(grp)
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
            db.execute('INSERT INTO "%s" VALUES (10,?,0,1000,?,NULL,NULL,NULL,10,10)' % TABLE,
                       (PAT_TYPE, pat_xml()))
            db.execute(f'INSERT INTO "{grp_table}" VALUES (10,?,0,1000,?,NULL,NULL,NULL,10,10)',
                       (PAT_TYPE, pat_xml(from_u="friend-a", chat_u=grp, title="群友 拍了拍 我")))
        priv_cmd = dict(self._private_command(10, "好友 拍了拍 我"), senderId=CHAT)
        grp_event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", grp, "shard-a.db", 10]).encode()).hexdigest()
        grp_cmd = dict(self.command, chatType="group", chatId=grp, sourceEventId=grp_event,
                       sourceCursor=json.dumps(dict(shard="shard-a.db", localId=10)),
                       senderId="friend-a", sentAt=1000000, anchorText="群友 拍了拍 我")
        group_peer = dict(chatId=grp, chatType="group", groupMode="regular")

        self.evidence.source_observation = lambda _eid: {"disposition": "pat"}
        self.assertTrue(self.evidence.private_origin_current(priv_cmd))
        self.assertTrue(self.evidence.group_origin_current(grp_cmd, group_peer))
        self.assertFalse(self.evidence.group_origin_current(
            grp_cmd, dict(chatId=grp, chatType="group", groupMode="canary", triggerSenderId="friend-a", triggerText="abc")))

        # disposition 错配必须拒绝（比如原观察记录不是 pat）
        self.evidence.source_observation = lambda _eid: {"disposition": "text"}
        self.assertFalse(self.evidence.private_origin_current(priv_cmd))
        self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))
        self.evidence.source_observation = lambda _eid: {"disposition": "pat"}

        # 改 title / 改 patted / 改 from / 撤回，私聊与群聊全都要 fail closed
        for p_sql, p_arg, g_sql, g_arg in [
            ('UPDATE "%s" SET message_content=? WHERE local_id=10' % TABLE, (pat_xml(title="改过的标题"),),
             f'UPDATE "{grp_table}" SET message_content=? WHERE local_id=10', (pat_xml(from_u="friend-a", chat_u=grp, title="改过的标题"),)),
            ('UPDATE "%s" SET message_content=? WHERE local_id=10' % TABLE, (pat_xml(patted_u="someone-else"),),
             f'UPDATE "{grp_table}" SET message_content=? WHERE local_id=10', (pat_xml(from_u="friend-a", chat_u=grp, patted_u="someone-else", title="群友 拍了拍 我"),)),
            ('UPDATE "%s" SET message_content=? WHERE local_id=10' % TABLE, (pat_xml(from_u="other"),),
             f'UPDATE "{grp_table}" SET message_content=? WHERE local_id=10', (pat_xml(from_u="other", chat_u=grp, title="群友 拍了拍 我"),)),
            ('UPDATE "%s" SET local_type=10000,message_content=? WHERE local_id=10' % TABLE, ("message recalled",),
             f'UPDATE "{grp_table}" SET local_type=10000,message_content=? WHERE local_id=10', ("message recalled",)),
        ]:
            with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
                db.execute(p_sql, p_arg)
                db.execute(g_sql, g_arg)
            self.assertFalse(self.evidence.private_origin_current(priv_cmd))
            self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))
            with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
                db.execute('UPDATE "%s" SET local_type=?,message_content=? WHERE local_id=10' % TABLE, (PAT_TYPE, pat_xml()))
                db.execute(f'UPDATE "{grp_table}" SET local_type=?,message_content=? WHERE local_id=10',
                           (PAT_TYPE, pat_xml(from_u="friend-a", chat_u=grp, title="群友 拍了拍 我")))

    def test_pat_evidence_requires_observation_and_full_title_hash(self):
        from test_database_reader import create_table_for
        from yuyu_transport.wechat_pat import PAT_TYPE
        def pat_xml(from_u, chat_u, title):
            return (f'<?xml version="1.0"?><msg><appmsg><type>62</type><title>{title}</title>'
                    f'<patinfo><fromusername>{from_u}</fromusername><chatusername>{chat_u}</chatusername>'
                    f'<pattedusername>fixture-account</pattedusername></patinfo></appmsg></msg>')
        grp = "pat-hash@chatroom"
        grp_table = create_table_for(self.root / "shard-a.db", grp)
        self.evidence.allowed.add(grp)
        long_a = "甲" * 210 + "尾巴A"
        long_b = "甲" * 210 + "尾巴B"
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
            db.execute('INSERT INTO "%s" VALUES (11,?,0,1000,?,NULL,NULL,NULL,11,11)' % TABLE,
                       (PAT_TYPE, pat_xml(CHAT, CHAT, long_a)))
            db.execute(f'INSERT INTO "{grp_table}" VALUES (11,?,0,1000,?,NULL,NULL,NULL,11,11)',
                       (PAT_TYPE, pat_xml("friend-a", grp, long_a)))
        priv_cmd = dict(self._private_command(11, long_a[:200]), senderId=CHAT)
        grp_event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", grp, "shard-a.db", 11]).encode()).hexdigest()
        grp_cmd = dict(self.command, chatType="group", chatId=grp, sourceEventId=grp_event,
                       sourceCursor=json.dumps(dict(shard="shard-a.db", localId=11)),
                       senderId="friend-a", sentAt=1000000, anchorText=long_a[:200])
        group_peer = dict(chatId=grp, chatType="group", groupMode="regular")
        title_hash = hashlib.sha256(long_a.encode("utf-8")).hexdigest()

        self.evidence.source_observation = None
        self.assertFalse(self.evidence.private_origin_current(priv_cmd))
        self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

        self.evidence.source_observation = lambda _eid: None
        self.assertFalse(self.evidence.private_origin_current(priv_cmd))
        self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

        self.evidence.source_observation = lambda eid: {
            "disposition": "pat",
            "patFrom": CHAT if eid == priv_cmd["sourceEventId"] else "friend-a",
            "pattedUser": "fixture-account",
            "patTitleHash": title_hash,
        }
        self.assertTrue(self.evidence.private_origin_current(priv_cmd))
        self.assertTrue(self.evidence.group_origin_current(grp_cmd, group_peer))

        # 改 title 第 200 字之后内容（anchorText[:200] 未变），必须靠 patTitleHash 识破
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
            db.execute('UPDATE "%s" SET message_content=? WHERE local_id=11' % TABLE, (pat_xml(CHAT, CHAT, long_b),))
            db.execute(f'UPDATE "{grp_table}" SET message_content=? WHERE local_id=11', (pat_xml("friend-a", grp, long_b),))
        self.assertFalse(self.evidence.private_origin_current(priv_cmd))
        self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

    def test_regular_group_media_origin_requires_matching_observation(self):
        from test_database_reader import create_table_for
        grp = "media-group@chatroom"
        grp_table = create_table_for(self.root / "shard-a.db", grp)
        self.evidence.allowed.add(grp)
        content = '<msg><img md5="abc" length="123" /></msg>'
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
            db.execute(f'INSERT INTO "{grp_table}" VALUES (12,3,1,1000,?,NULL,NULL,NULL,12,12)', (content,))
        grp_event = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", grp, "shard-a.db", 12]).encode()).hexdigest()
        grp_cmd = dict(self.command, chatType="group", chatId=grp, sourceEventId=grp_event,
                       sourceCursor=json.dumps(dict(shard="shard-a.db", localId=12)),
                       senderId="friend-a", sentAt=1000000, anchorText="[图片]")
        group_peer = dict(chatId=grp, chatType="group", groupMode="regular")
        original_decode = self.source.decode

        def decode(row, maps):
            value = original_decode(row, maps)
            if row["local_type"] == 3:
                value["type"] = "图片"
            return value

        self.source.decode = decode
        try:
            obs = {
                key: grp_cmd[key]
                for key in ("accountId", "generation", "chatId", "chatType", "senderId", "sentAt", "sourceCursor")
            }
            obs.update(disposition="media", sourceType="图片", sortSeq="12", text=content)

            self.evidence.source_observation = None
            self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

            self.evidence.source_observation = lambda _eid: dict(obs, disposition="text")
            self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

            self.evidence.source_observation = lambda eid: obs if eid == grp_event else None
            self.assertTrue(self.evidence.group_origin_current(grp_cmd, group_peer))

            with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
                db.execute(f'UPDATE "{grp_table}" SET sort_seq=99 WHERE local_id=12')
            self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))

            with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
                db.execute(f'UPDATE "{grp_table}" SET sort_seq=12,message_content=? WHERE local_id=12', ('<img md5="changed"/>',))
            self.assertFalse(self.evidence.group_origin_current(grp_cmd, group_peer))
        finally:
            self.source.decode = original_decode
            self.evidence.source_observation = None

    def test_removed_group_memory_source_allowed_with_spool_proof_and_still_detects_recall(self):
        from test_database_reader import create_table_for
        removed_group = "999990001@chatroom"
        grp_table = create_table_for(self.root / "shard-a.db", removed_group)
        text = "旧群里曾经说过的话"
        with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
            db.execute(f'INSERT INTO "{grp_table}" VALUES (7,1,1,1000,?,NULL,NULL,NULL,7,7)', ("friend-a:\n" + text,))
        ev_id = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", removed_group, "shard-a.db", 7]).encode()).hexdigest()
        proof = dict(
            sourceEventId=ev_id,
            sourceCursor=json.dumps(dict(shard="shard-a.db", localId=7)),
            chatId=removed_group,
            chatType="group",
            senderId="friend-a",
            sentAt=1000000,
            textHash=hashlib.sha256(text.encode()).hexdigest(),
        )
        # 未授权且未在 spool 采集过：必须报 MemorySourceInvalid（不能被当成 SourceUnavailable）
        with self.assertRaises(MemorySourceInvalid):
            self.evidence.memory_sources_current([proof])
        # 有本机 spool 采集证明：即使该群已移出 self.allowed，仍正常完成只读撤回比对
        self.evidence.collected_source = lambda sid: sid == ev_id
        try:
            self.assertIsNone(self.evidence.memory_sources_current([proof]))
            # 若原群消息被撤回或修改，必须依然拦截
            with closing(sqlite3.connect(self.root / "shard-a.db")) as db, db:
                db.execute(f'UPDATE "{grp_table}" SET message_content=? WHERE local_id=7', ("friend-a:\n撤回后",))
            self.assertEqual(self.evidence.memory_sources_current([proof]), ev_id)
            # 非法 chatId 格式（group 不以 @chatroom 结尾）即便有 collected_source 也必须拒绝
            bad_id = "wxdb:" + hashlib.sha256(encoded(["fixture-account", "epoch-a", "not-a-group", "shard-a.db", 7]).encode()).hexdigest()
            self.evidence.collected_source = lambda sid: True
            with self.assertRaises(MemorySourceInvalid):
                self.evidence.memory_sources_current([dict(proof, chatId="not-a-group", sourceEventId=bad_id)])
        finally:
            self.evidence.collected_source = None
