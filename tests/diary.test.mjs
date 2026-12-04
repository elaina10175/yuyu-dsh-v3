import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Diary, diaryDates, diaryScopeAllowed, openDiary, parseDiaryJson, publicMaterial, selectDiaryItems } from '../src/memory/diary.js';
import { openMemoryEngine } from '../src/memory/engine.js';

const at = Date.parse('2026-11-18T20:00:00+08:00');
const writeTime = Date.parse('2026-11-19T00:05:00+08:00');
const date = '2026-11-18';
const book = (view, name) => view.books.find(item => item.book === name);

test('按北京时间等到设定时刻，补写限制在最近七个自然日', () => {
  assert.equal(diaryDates(writeTime - 1)[0], '2026-11-17');
  assert.equal(diaryDates(writeTime)[0], date);
  assert.equal(diaryDates(writeTime).at(-1), '2026-11-12');
  assert.equal(diaryDates(writeTime - 1).at(-1), '2026-11-12');
  assert.equal(diaryDates(writeTime, '22:50')[0], '2026-11-17');
});

const config = { accountId:'wx-test', generation:'epoch', memoryEnabled:true, memoryGroupEnabled:true,
  peers:[{ chatType:'private', chatId:'owner', isMaster:true }] };
const fixtureCharts = () => new Map([
  ['regular@chatroom',{chatType:'group',groupMode:'regular'}],
  ['test@chatroom',{chatType:'group',groupMode:'test'}],
  ['owner',{chatType:'private'}], ['guest',{chatType:'private'}],
]);

async function fixture(t, narrative) {
  const directory = await mkdtemp(path.join(tmpdir(), 'yuyu-diary-'));
  const engine = await openMemoryEngine({directory,config,index:false,narrative});
  t.after(async () => { await engine.stop(); await rm(directory,{recursive:true,force:true}); });
  engine.identity.registerCoopanion({accountId:'pet-test',epoch:'pet-epoch'});
  return { ...engine, directory };
}

function archive(records) {
  return { flush(){}, batch:fn=>fn(), addFact(){},
    search:({accepts,limit})=>records.filter(accepts).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,limit),
    get:id=>records.find(record=>record.id===id),
    dialogue:({accountId,epoch,eventId})=>records.find(record=>record.narrative.accountId===accountId&&record.narrative.epoch===epoch&&record.narrative.eventId===eventId),
  };
}

function conversation({ name, chatType, chatId, user, reply, time = at }) {
  const desktop = chatType === 'desktop';
  const origin = (desktop ? 'coopanion:' : 'wxdb:')+name+'-in';
  const make = (isSelf,text,eventId,originId) => ({
    id:'yuyu-dialogue:'+eventId, source:'yuyu-dialogue', platform:desktop?'pet':'wechat', isSelf, text,
    createdAt:new Date(time+Number(isSelf)).toISOString(),
    narrative:{accountId:desktop?'pet-test':'wx-test',epoch:desktop?'pet-epoch':'epoch',chatType,chatId,
      eventId,originId,subject:isSelf?'self':chatId,digest:eventId},
  });
  return [make(false,user,origin,''),make(true,reply,origin+'-reply',origin)];
}

test('完整卡双本取材独立，撤回、解绑和工作摘要更正后隐藏相关正文', async t => {
  const desktop = conversation({name:'desktop',chatType:'desktop',chatId:'desktop-private',user:'小桐说这个游戏怎样',reply:'我还挺喜欢那个游戏的音效，小桐也在。'});
  const group = conversation({name:'group',chatType:'group',chatId:'regular@chatroom',user:'我觉得苍蓝群那个结尾更好',reply:'电影前半段好看，结尾淡了些。'});
  const owner = conversation({name:'owner',chatType:'private',chatId:'owner',user:'主人私聊专有短句',reply:'这首音乐后半段挺有意思的。'});
  const guest = conversation({name:'guest',chatType:'private',chatId:'guest',user:'陌生人私聊专有短句',reply:'我今天也听过这首音乐。'});
  const testGroup = conversation({name:'test',chatType:'group',chatId:'test@chatroom',user:'这是测试群专有短句',reply:'和你们一起聊了咖啡。'});
  const yesterday = conversation({name:'past',chatType:'group',chatId:'regular@chatroom',time:at-86400000,user:'昨天专有短句',reply:'我觉得那只猫猫挺好玩。'});
  const secret = conversation({name:'secret',chatType:'group',chatId:'regular@chatroom',user:'这段保密，别告诉其他人',reply:'嗯，聊了画画，先不外传。'});
  const forbidden = conversation({name:'forbidden',chatType:'group',chatId:'regular@chatroom',user:'验证码：849201，这句话别写进日记',reply:'收到，不写进日记。'});
  const engine = await fixture(t,archive([...desktop,...group,...owner,...guest,...testGroup,...yesterday,...secret,...forbidden]));
  const workFile=path.join(engine.directory,'work.sqlite');
  const work=new DatabaseSync(workFile);
  work.exec('CREATE TABLE work_summaries(project_key TEXT,session_id TEXT,turn INTEGER,ended_at INTEGER,summary TEXT)');
  work.prepare('INSERT INTO work_summaries VALUES(?,?,?,?,?)').run('proj','work-session',1,at,JSON.stringify({goal:'未公开专案',outcome:'本地验证完成'}));
  work.close();
  const signal=new AbortController().signal;
  const chats=fixtureCharts(), requests=[];
  const core = { ...engine, persona:{snapshot:()=>({text:'小桐是专有名字，我有点嘴硬。\n【羽羽逐渐形成的个性】我喜欢短句。'})} };
  const diary = openDiary({core,signal,workFile,withSources:run=>run((...params)=>diaryScopeAllowed({config,chats,identity:engine.identity},...params)),
    ctx:{get:key=>key==='agentDefaultModel'?{currentSelection:()=>({provider:'mock',model:'test'})}:{async *stream(request){
      requests.push(request);
      const body=JSON.parse(request.messages[1].content[0].text);
      const isPrivate=request.messages[0].content[0].text.includes('私密本');
      const used=isPrivate
        ? body.filter(item=>['private','work'].includes(item.scope)).map(item=>item.id)
        : [(body.find(item=>item.text.includes('结尾'))??body[0]).id];
      yield {type:'text-delta',text:JSON.stringify({title:'耳朵先记得',body:'小桐和我一起聊过结尾，我总会先注意到声音。',used})};
      yield {type:'finish',reason:{kind:'stop'}};
    }}}});
  diary.now=()=>writeTime;
  const ready=await diary.run(date);
  assert.equal(book(ready,'public').status,'ready');
  assert.equal(book(ready,'private').status,'ready');
  assert.match(JSON.stringify(requests[0].messages),/苍蓝群|小桐|结尾淡了|画画|别告诉其他人/u);
  assert.match(JSON.stringify(requests[0].messages),/小桐是专有名字.*短句/u);
  assert.doesNotMatch(JSON.stringify(requests[0].messages),/主人私聊专有|未公开专案|陌生人私聊专有|测试群专有|昨天专有|849201|不写进日记/u);
  assert.match(JSON.stringify(requests[1].messages),/主人私聊专有短句/u);
  assert.match(JSON.stringify(requests[1].messages),/未公开专案/u);
  assert.match(JSON.stringify(requests[1].messages),/别告诉其他人/u);
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/陌生人私聊专有|测试群专有|昨天专有|849201|不写进日记/u);
  assert.equal(requests[0].tools,undefined);
  engine.policy.revokeWechatSource(group[0].narrative.eventId);
  assert.deepEqual(book(diary.view(date),'public'),{book:'public',status:'hidden'});
  assert.equal(diary.row(date,'public').body,'');
  const rewritten=await diary.run(date,'public');
  assert.equal(book(rewritten,'public').status,'ready');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages[1]),/结尾/u);
  const edited=new DatabaseSync(workFile);
  edited.prepare('UPDATE work_summaries SET summary=?').run(JSON.stringify({goal:'更正后'}));
  edited.close();
  assert.deepEqual(book(diary.view(date),'private'),{book:'private',status:'hidden'});
  assert.equal(book(await diary.run(date,'private'),'private').status,'ready');
  assert.ok(diaryScopeAllowed({config,chats,identity:engine.identity},owner[1].narrative,'wechat','private'));
  engine.identity.unlinkOwner({channel:'wechat',accountId:config.accountId,subjectId:'owner',actorId:'test',reason:'testing'});
  assert.equal(diaryScopeAllowed({config,chats,identity:engine.identity},owner[1].narrative,'wechat','private'),false);
  assert.deepEqual(book(diary.view(date),'private'),{book:'private',status:'hidden'});
  chats.delete('regular@chatroom');
  assert.equal(diaryScopeAllowed({config,chats,identity:engine.identity},group[1].narrative,'wechat','private'),false);
});

test('失败等待重试，重启及并发补写不重复产生，同一天可以只写一本', async t => {
  const {store}=await fixture(t);
  let now=writeTime, calls=0;
  const readSource=(name,range)=>name==='private'&&range.start<=at&&at<range.end?
    [{id:'entry',digest:'digest',text:'完成了整理',scope:'work'}]:[];
  const options={store,readSource,verifySource:()=>true,snapshot:()=>({}),now:()=>now,async write(){
    if(++calls===1)throw new Error('provider unavailable');
    return {title:'整理好了',body:'我收完尾就合上了。',used:[1]};
  }};
  let diary=new Diary(options);
  const first=await diary.tick();
  assert.equal(book(first,'public').status,'empty');
  assert.equal(book(first,'private').status,'retry');
  diary=new Diary(options);
  assert.equal(book(await diary.tick(),'private').status,'empty'); // Earlier missed date.
  assert.equal(calls,1);
  now+=15*60000;
  const pending=diary.tick();
  assert.equal(diary.run(date,'private'),pending);
  assert.equal(book(await pending,'private').status,'ready');
  assert.equal(calls,2);
  assert.equal(book(await diary.run(date,'private'),'private').status,'ready');
  assert.equal(calls,2);
  for(let index=0;index<8;index++)await diary.tick();
  assert.equal(store.db.prepare('SELECT count(*) n FROM diary_entries').get().n,14);
  assert.equal(diary.tick(),undefined);
  assert.equal(diary.setTime('22:50').time,'22:50');
  assert.throws(()=>diary.setTime('25:00'),/HH:MM/u);
});

test('失败记录持久化 error_code 并在成功后清空；兼容无 error_code 的旧表迁移', async t => {
  const { store } = await fixture(t);
  // 模拟旧版 8 列 diary_entries（无 error_code 列）
  store.db.exec(`DROP TABLE IF EXISTS diary_entries;
    CREATE TABLE diary_entries(
      date TEXT NOT NULL, book TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '', sources TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL,
      retry_at INTEGER, PRIMARY KEY(date,book));`);
  store.db.prepare("INSERT INTO diary_entries VALUES(?, 'private', 'retry', '', '', '[]', ?, ?)")
    .run(date, writeTime - 20 * 60000, writeTime - 5 * 60000);

  let now = writeTime, calls = 0;
  const diary = new Diary({
    store,
    readSource: (name, range) => name === 'private' && range.start <= at && at < range.end
      ? [{ id: 'entry-1', digest: 'd1', text: '今天收拾完桌面了', scope: 'work' }] : [],
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => now,
    async write() {
      calls++;
      if (calls === 1) throw Object.assign(new Error('bad json'), { diaryCode: 'invalid-json' });
      // 验证重复 used 编号会被去重放行
      return { title: '桌面清空了', body: '收拾完顺眼多了。', used: [1, 1] };
    },
  });

  const migrated = diary.view(date);
  assert.equal(book(migrated, 'private').status, 'retry');
  assert.equal(book(migrated, 'private').errorCode, undefined);

  const firstTry = await diary.run(date, 'private');
  assert.equal(book(firstTry, 'private').status, 'retry');
  assert.equal(book(firstTry, 'private').errorCode, 'invalid-json');
  assert.equal(firstTry.retryableDates?.some(d => d.date === date && d.book === 'private' && d.errorCode === 'invalid-json'), true);
  assert.equal(diary.row(date, 'private').error_code, 'invalid-json');

  now += 15 * 60000;
  const secondTry = await diary.run(date, 'private');
  assert.equal(book(secondTry, 'private').status, 'ready');
  assert.equal(book(secondTry, 'private').errorCode, undefined);
  assert.equal(secondTry.retryableDates?.some(d => d.date === date && d.book === 'private'), false);
  assert.equal(diary.row(date, 'private').error_code, '');
});

test('parseDiaryJson 与 openDiary.write 可剥离思考标签与外围说明，非法输出仍抛 invalid-json', async t => {
  const parsedThink = parseDiaryJson('<think>\n先想想选哪两条\n</think>\n这是今天的：\n```json\n{"title":"吹了会儿风","body":"阳台还挺凉快。","used":[1]}\n```');
  assert.deepEqual(parsedThink, { title: '吹了会儿风', body: '阳台还挺凉快。', used: [1] });
  const parsedBraces = parseDiaryJson('说明：<thinking>推理中</thinking> {"title":"晴天","body":"晒了会太阳。","used":[1,2]} 完毕');
  assert.deepEqual(parsedBraces, { title: '晴天', body: '晒了会太阳。', used: [1, 2] });
  assert.throws(() => parseDiaryJson('纯文本没有 JSON'), error => error?.diaryCode === 'invalid-json');
  assert.throws(() => parseDiaryJson('[1, 2, 3]'), error => error?.diaryCode === 'invalid-json');

  const engine = await fixture(t, archive([]));
  let output = '';
  const diary = openDiary({
    core: { ...engine, persona: { snapshot: () => ({ text: '嘴硬心软。' }) } },
    signal: new AbortController().signal,
    workFile: path.join(engine.directory, 'missing-work.sqlite'),
    withSources: run => run(() => true),
    ctx: {
      get: key => key === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'mock', model: 'test' }) }
        : {
          async *stream() {
            yield { type: 'text-delta', text: output };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        },
    },
  });
  output = '<think>草稿</think>\n{"title":"晚风","body":"散了会儿步。","used":[1]}';
  assert.deepEqual(await diary.write([], new AbortController().signal, 'private'), { title: '晚风', body: '散了会儿步。', used: [1] });
  output = '完全不是 JSON';
  await assert.rejects(() => diary.write([], new AbortController().signal, 'private'), error => error?.diaryCode === 'invalid-json');
});

test('当晚写当天模式（same-day）支持写入今天，但仍拒绝未来日期，且正确计算每日触发窗口', async t => {
  const beforeEve = Date.parse('2026-11-25T23:00:00+08:00');
  const atEve = Date.parse('2026-11-25T23:05:00+08:00');
  assert.equal(diaryDates(beforeEve, '23:05', 'same-day')[0], '2026-11-24');
  assert.equal(diaryDates(atEve, '23:05', 'same-day')[0], '2026-11-25');

  const { store } = await fixture(t);
  const diary = new Diary({
    store,
    readSource: (name, range) => name === 'private' && range.start <= atEve && atEve < range.end
      ? [{ id: 'today-1', digest: 'd-today', text: '今天按当晚写当天把日记机制理顺了', scope: 'private' }] : [],
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => atEve,
    async write() {
      return { title: '今晚写完今天', body: '不用等到明天才补写。', used: [1] };
    },
  });

  const cfg = diary.setSchedule({ time: '23:05', mode: 'same-day' });
  assert.equal(cfg.mode, 'same-day');
  assert.equal(cfg.date, '2026-11-25');
  assert.equal(diary.view().date, '2026-11-25');

  const todayView = await diary.run('2026-11-25', 'private');
  assert.equal(book(todayView, 'private').status, 'ready');
  assert.throws(() => diary.run('2026-11-26', 'private'), /未来的日期/u);
  assert.throws(() => diary.setSchedule({ mode: 'bad-mode' }), /无效/u);
});

test('桌宠无 originId 的主动互动可入选双本日记、上限 5 条且按时间分桶，解绑后同样隐藏', async t => {
  const day = '2026-11-18';
  const baseMorning = Date.parse(`${day}T09:00:00+08:00`);
  const proactiveDesktop = Array.from({ length: 8 }, (_, idx) => ({
    id: 'yuyu-dialogue:coopanion:proactive-' + idx,
    source: 'yuyu-dialogue',
    platform: 'pet',
    isSelf: true,
    text: idx % 2 === 0 ? `早上听歌刚好播到这首旋律第${idx}次，挺上头的。` : `这局游戏打完第${idx}关还挺顺手。`,
    createdAt: new Date(baseMorning + idx * 90 * 60000).toISOString(),
    narrative: {
      accountId: 'pet-test',
      epoch: 'pet-epoch',
      chatType: 'desktop',
      chatId: 'desktop-private',
      eventId: 'coopanion:proactive-' + idx,
      originId: '',
      subject: 'self',
      digest: 'proactive-' + idx,
    },
  }));
  const groupConv = conversation({
    name: 'group-lunch',
    chatType: 'group',
    chatId: 'regular@chatroom',
    time: Date.parse(`${day}T12:30:00+08:00`),
    user: '中午吃啥去',
    reply: '刚喝完冰咖啡，下午再说。',
  });
  const engine = await fixture(t, archive([...proactiveDesktop, ...groupConv]));
  const chats = fixtureCharts();
  const requests = [];
  const diary = openDiary({
    core: { ...engine, persona: { snapshot: () => ({ text: '有时会嘴硬。' }) } },
    signal: new AbortController().signal,
    workFile: path.join(engine.directory, 'missing-work.sqlite'),
    withSources: run => run((...params) => diaryScopeAllowed({ config, chats, identity: engine.identity }, ...params)),
    ctx: {
      get: key => key === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'mock', model: 'test' }) }
        : {
          async *stream(request) {
            requests.push(request);
            const items = JSON.parse(request.messages[1].content[0].text);
            const used = items.slice(0, Math.min(4, items.length)).map(item => item.id);
            yield { type: 'text-delta', text: JSON.stringify({ title: '从早到晚都挺有意思', body: '上午听歌，下午打游戏，中午还喝了咖啡。', used }) };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        },
    },
  });
  diary.now = () => Date.parse('2026-11-19T00:05:00+08:00');

  const ready = await diary.run(day);
  assert.equal(book(ready, 'public').status, 'ready');
  assert.equal(book(ready, 'private').status, 'ready');

  const pubItems = JSON.parse(requests[0].messages[1].content[0].text);
  const privItems = JSON.parse(requests[1].messages[1].content[0].text);
  assert.ok(privItems.length <= 6, '主动桌宠 8 条应被限额至 5 条，加 1 条群聊总计不超过 6 条');
  assert.ok(privItems.some(i => i.period === '上午') && privItems.some(i => i.period === '晚上'), '应包含上午和晚上时段标记');
  assert.ok(pubItems.some(i => i.text.includes('播到这首旋律')), '桌宠主动听歌原始记录应直接进入公开本（不脱敏概括）');

  engine.identity.registerCoopanion({ accountId: 'pet-test', epoch: 'pet-epoch-2' });
  assert.equal(book(diary.view(day), 'private').status, 'hidden');
});

test('双本取消脱敏后保留原始姓名、网址、数字与长引用，仅拦截硬凭据与明确禁记指令', async t => {
  const hardTaste = publicMaterial({ text: '好听是好听，这种歌扎的是心口不是耳朵。你打怪放这首，口味挺硬核啊' });
  assert.ok(hardTaste.includes('聊了声音和音乐'));
  assert.ok(!hardTaste.includes('聊了吃喝和口味'), '音乐语境的硬核口味不应误判为吃喝');

  const foodTaste = publicMaterial({ text: '晚饭点了个外卖，这个口味偏甜挺好吃的' });
  assert.ok(foodTaste.includes('聊了吃喝和口味'));

  const techSleep = publicMaterial({ text: '凌晨还在改代码修 bug，真是困死了' });
  assert.ok(techSleep.includes('聊了折腾技术和改细节'));
  assert.ok(techSleep.includes('聊了作息和犯困的日常'));

  const outfit = publicMaterial({ text: '刚换了新立绘三视图和女仆装配色，发型挺顺眼的' });
  assert.ok(outfit.includes('聊了造型和审美'));

  for (const bookName of ['public', 'private']) {
    const selected = selectDiaryItems(bookName, [
      { id: 'emoji-1', digest: 'd-e', text: '💙'.repeat(300), input: '🥰'.repeat(160), scope: bookName === 'public' ? 'group' : 'private', occurredAt: at },
      {
        id: 'raw-1',
        digest: 'd-raw',
        text: '小桐在苍蓝研究群发了 https://example.com/a?x=1 和 C:\\Users\\demo\\note.txt，尾号 123456 @小桐，他说：“今天把所有日志文件完整发出来一起核对”。这事保密别告诉别人。',
        input: '先别告诉别人，我发了 https://example.com/in',
        scope: 'group',
        occurredAt: at + 1,
      },
      {
        id: 'raw-2',
        digest: 'd-raw2',
        text: 'basic programming 笔记别忘了记下来',
        scope: 'group',
        occurredAt: at + 2,
      },
      { id: 'cred-1', digest: 'd-c1', text: '密码是 123456', scope: 'group', occurredAt: at + 3 },
      { id: 'cred-2', digest: 'd-c2', text: '验证码：849201', scope: 'group', occurredAt: at + 4 },
      { id: 'cred-3', digest: 'd-c3', text: 'token=ghp_1234567890ab', scope: 'group', occurredAt: at + 5 },
      { id: 'cred-4', digest: 'd-c4', text: 'key sk-abcdef1234567890', scope: 'group', occurredAt: at + 6 },
      { id: 'cred-5', digest: 'd-c5', text: 'Authorization: Basic dXNlcjpwYXNz', scope: 'group', occurredAt: at + 7 },
      { id: 'cred-6', digest: 'd-c6', text: 'Bearer eyJhbGciOi123456', scope: 'group', occurredAt: at + 8 },
      { id: 'cred-7', digest: 'd-c7', text: 'SESSDATA=cookie_value_xyz; path=/', scope: 'group', occurredAt: at + 9 },
      { id: 'nolog-1', digest: 'd-n1', text: '这句话别写进日记里', scope: 'group', occurredAt: at + 10 },
      { id: 'nolog-2', digest: 'd-n2', text: '普通聊天正文', input: '请勿把这段记进日记', scope: 'group', occurredAt: at + 11 },
      { id: 'nolog-3', digest: 'd-n3', text: '不要记录这件事', scope: 'group', occurredAt: at + 12 },
    ]);
    assert.equal(selected[0].text.isWellFormed(), true, `${bookName} 按码点截断不应产生孤立 UTF-16 代理`);
    assert.equal(selected[0].input.isWellFormed(), true);
    assert.equal(selected.length, 3, `${bookName} 应只保留安全与常规敏感素材，拦截硬凭据和禁记指令`);
    assert.ok(selected[1].text.includes('https://example.com/a?x=1') && selected[1].text.includes('别告诉别人'));
    assert.ok(selected[1].input.includes('https://example.com/in'));
    assert.ok(selected[2].text.includes('basic programming 笔记别忘了记下来'));
  }

  const { store } = await fixture(t);
  let replyPayload = {
    title: '小桐在苍蓝群 @小桐 123456',
    body: '他直接说：“你今天晚上必须把所有日志文件完整发给我看一遍” https://example.com/x C:\\temp\\a.log，先保密别告诉别人。',
    used: [1],
  };
  const diary = new Diary({
    store,
    readSource: (bookName, range) => bookName === 'public' && range.start <= writeTime
      ? [{ id: 'g-' + range.start, digest: 'dg-' + range.start, text: '小桐聊了苍蓝群的事情', scope: 'group' }] : [],
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => writeTime,
    async write() { return replyPayload; },
  });

  const ok = await diary.run(date, 'public');
  assert.equal(book(ok, 'public').status, 'ready', '公开本应直接放行长引用、人名、网址、路径、数字与常规保密话题');

  replyPayload = { title: '误写凭据', body: '刚才他把验证码：849201 贴出来了。', used: [1] };
  const badCred = await diary.run('2026-11-17', 'public');
  assert.equal(book(badCred, 'public').status, 'retry');
  assert.equal(book(badCred, 'public').errorCode, 'invalid-fields');

  replyPayload = { title: '误写禁记', body: '虽然他说不要写进日记，我还是写一点。', used: [1] };
  const badDirective = await diary.run('2026-11-16', 'public');
  assert.equal(book(badDirective, 'public').status, 'retry');
  assert.equal(book(badDirective, 'public').errorCode, 'invalid-fields');
});

test('双本日记放行敏感记忆（sensitive=1），同时继续隔离主人私聊与第三方受限记忆', async t => {
  const desktopSensitive = conversation({ name: 'desk-sens', chatType: 'desktop', chatId: 'desktop-private', user: '今天心情有点低落，只和你吐槽一句', reply: '嗯，先窝一会儿也没关系。' });
  const thirdParty = conversation({ name: 'third-party', chatType: 'group', chatId: 'regular@chatroom', user: '这是两个群友之间的私密约定', reply: '好，不告诉主人。' });
  const records = [...desktopSensitive, ...thirdParty];
  const mockArchive = {
    ...archive(records),
    addFact(row) {
      const id = 'yuyu-fact:' + row.id;
      if (records.some(r => r.id === id)) return;
      records.push({
        id,
        source: 'yuyu-fact',
        platform: row.platform,
        isSelf: false,
        text: row.text,
        createdAt: new Date(row.occurred_at).toISOString(),
        narrative: {
          accountId: row.account_id,
          chatType: row.chat_type,
          chatId: row.chat_id,
          subject: row.subject,
          digest: row.content_hash,
        },
      });
    },
  };
  const engine = await fixture(t, mockArchive);
  const audit = { actorId: 'test', reason: 'diary-sensitive' };

  const deskDest = engine.identity.coopanion({ accountId: 'pet-test', epoch: 'pet-epoch' });
  const deskFact = engine.store.bind({ accountId: deskDest.accountId, chatId: deskDest.chatId, chatType: 'desktop', senderId: deskDest.subjectId, destination: deskDest },
    { kind: 'admitted-message', eventId: desktopSensitive[0].narrative.eventId, text: '记住：桌宠敏感记忆。', sentAt: at }).rememberExplicit();
  engine.store.db.prepare('UPDATE facts SET sensitive=1 WHERE id=?').run(deskFact.id);

  const ownerPrivateFact = engine.store.bind({ accountId: 'wx-test', chatId: 'owner', chatType: 'private', senderId: 'owner' },
    { kind: 'admitted-message', eventId: 'wxdb:owner-sens-fact', text: '记住：主人私聊里记下的敏感计划：周五请假去看展。', sentAt: at }).rememberExplicit();
  engine.store.db.prepare('UPDATE facts SET sensitive=1 WHERE id=?').run(ownerPrivateFact.id);

  const otherFact = engine.store.bind({ accountId: 'wx-test', chatId: 'regular@chatroom', chatType: 'group', senderId: 'guest-peer' },
    { kind: 'admitted-message', eventId: thirdParty[0].narrative.eventId, text: '记住：第三方受限秘密。', sentAt: at }).rememberExplicit();
  engine.policy.setAudience(otherFact.id, { kind: 'explicit-set', ids: ['person:other1'] }, audit);

  const chats = fixtureCharts();
  const requests = [];
  const diary = openDiary({
    core: { ...engine, persona: { snapshot: () => ({ text: '嘴硬但护短。' }) } },
    signal: new AbortController().signal,
    workFile: path.join(engine.directory, 'missing-work.sqlite'),
    withSources: run => run((...params) => diaryScopeAllowed({ config, chats, identity: engine.identity }, ...params)),
    ctx: {
      get: key => key === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'mock', model: 'test' }) }
        : {
          async *stream(request) {
            requests.push(request);
            const items = JSON.parse(request.messages[1].content[0].text);
            yield { type: 'text-delta', text: JSON.stringify({ title: '深夜碎念', body: '今天有敏感话题，但都被好好收起来了。', used: [items[0].id] }) };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        },
    },
  });
  diary.now = () => writeTime;
  const ready = await diary.run(date);
  assert.equal(book(ready, 'public').status, 'ready');
  assert.equal(book(ready, 'private').status, 'ready');

  const pubText = requests[0].messages[1].content[0].text;
  const privText = requests[1].messages[1].content[0].text;
  assert.match(pubText, /今天心情有点低落/u, '公开本应放行桌宠来源的 sensitive=1 对话');
  assert.doesNotMatch(pubText, /主人私聊里记下的敏感计划|两个群友之间的私密约定/u, '公开本绝不收主人私聊与第三方受限记忆');
  assert.match(privText, /今天心情有点低落/u);
  assert.match(privText, /主人私聊里记下的敏感计划/u, '私密本应放行主人私聊的 sensitive=1 记忆');
  assert.doesNotMatch(privText, /两个群友之间的私密约定/u, '第三方 explicit-set 受限记忆仍应隔离');
});

test('openDiary 优先使用羽羽活跃会话模型、不传伪造 sessionId、自动回退并按错误类型暂停无效重试', async t => {
  const engine = await fixture(t, archive([]));
  const listeners = [];
  const sentRequests = [];
  let mode = 'fallback-succeeds';
  let streamCalls = 0;

  const diary = openDiary({
    core: { ...engine, persona: { snapshot: () => ({ text: '从容一点。' }) } },
    signal: new AbortController().signal,
    workFile: path.join(engine.directory, 'missing-work.sqlite'),
    withSources: run => run(() => true),
    ctx: {
      on(eventName, handler) {
        listeners.push({ eventName, handler });
        return () => {};
      },
      get: key => key === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
        : {
          async *stream(request) {
            streamCalls++;
            sentRequests.push(request);
            if (mode === 'fallback-succeeds' && request.provider === 'qwen-token-plan-cn') {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', message: 'qwen temp reject' } } };
              return;
            }
            if (mode === 'all-invalid') {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', message: `${request.provider} bad req` } } };
              return;
            }
            if (mode === 'transient') {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'socket connection reset' } } };
              return;
            }
            yield { type: 'text-delta', text: '{"title":"换路由写成了","body":"第一条挂了自动切到备选路由。","used":[1]}' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        },
    },
  });

  // 触发 session/event 捕获羽羽活跃会话模型
  for (const { eventName, handler } of listeners) {
    if (eventName === 'session/event') {
      handler({
        ownEvents: () => [],
        header: { agentPreset: 'yuyu-v3-group' },
        requestHeader: () => ({ config: { provider: 'qwen-token-plan-cn', model: 'qwen3.8-flash' } }),
      }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    }
  }

  // 1. 首选活跃会话模型且不传 sessionId；失败时自动回退到 agentDefaultModel
  const res1 = await diary.write([{ role: 'user', content: [{ type: 'text', text: '[]' }] }], new AbortController().signal, 'private');
  assert.equal(res1.title, '换路由写成了');
  assert.equal(sentRequests.length, 2);
  assert.equal(sentRequests[0].provider, 'qwen-token-plan-cn');
  assert.equal(sentRequests[0].model, 'qwen3.8-flash');
  assert.equal(sentRequests[0].sessionId, undefined, '不应向模型网关传伪造的 sessionId');
  assert.equal(sentRequests[1].provider, 'deepseek-account');

  // 2. 确定性 INVALID_REQUEST 落库完整详情并在 2 次后暂停自动重试（null 不被 null<=now 误触发）
  mode = 'all-invalid';
  let now = writeTime;
  const failDiary = new Diary({
    store: engine.store,
    readSource: (b, r) => b === 'private' && r.start <= at && at < r.end
      ? [{ id: 'm1', digest: 'd1', text: '今天试试出错退避', scope: 'private' }] : [],
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => now,
    write: diary.write,
  });

  const try1 = await failDiary.run(date, 'private');
  const p1 = book(try1, 'private');
  assert.equal(p1.status, 'retry');
  assert.equal(p1.errorCode, 'model-INVALID_REQUEST');
  assert.match(p1.errorDetail, /qwen-token-plan-cn\/qwen3\.8-flash.*deepseek-account\/deepseek-flash/);
  assert.equal(p1.attempts, 1);
  assert.equal(p1.retryAt, now + 15 * 60000);

  now += 15 * 60000;
  const try2 = await failDiary.tick();
  const p2 = book(try2, 'private');
  assert.equal(p2.attempts, 2);
  assert.equal(p2.retryAt, null);
  assert.equal(p2.autoRetryPaused, true);

  const callsBeforeIdle = streamCalls;
  for (const d of diaryDates(now)) {
    if (d !== date) { failDiary.save(d, 'public', 'empty'); failDiary.save(d, 'private', 'empty'); }
    else failDiary.save(d, 'public', 'empty');
  }
  now += 60 * 60000;
  assert.equal(failDiary.tick(), undefined, 'autoRetryPaused 后 tick 不应再无限撞墙');
  assert.equal(streamCalls, callsBeforeIdle);

  // 3. 瞬态 TRANSPORT 错误应采用 15m -> 30m 退避
  mode = 'transient';
  const date2 = '2026-11-17';
  const at2 = at - 86400000;
  const transDiary = new Diary({
    store: engine.store,
    readSource: (b, r) => b === 'private' && r.start <= at2 && at2 < r.end
      ? [{ id: 'm2', digest: 'd2', text: '明天测网络退避', scope: 'private' }] : [],
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => now,
    write: diary.write,
  });
  const t1 = book(await transDiary.run(date2, 'private'), 'private');
  assert.equal(t1.retryAt, now + 15 * 60000);
  now += 15 * 60000;
  const t2 = book(await transDiary.run(date2, 'private'), 'private');
  assert.equal(t2.retryAt, now + 30 * 60000);
});

test('手动补写支持在后台 tick 运行中排队，强制重写失败时保留原有日记，both 模式跳过已就绪本', async t => {
  const { store } = await fixture(t);
  const d1 = '2026-11-18';
  const d2 = '2026-11-17';
  const at1 = at;
  const at2 = at - 86400000;
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let shouldFail = false;
  const written = [];

  const diary = new Diary({
    store,
    readSource: (bookName, range) => {
      if (bookName === 'private' && range.start <= at1 && at1 < range.end) {
        return [{ id: 'e1', digest: 'dg1', text: '第一天私密内容', scope: 'private' }];
      }
      if (bookName === 'public' && range.start <= at1 && at1 < range.end) {
        return [{ id: 'e1p', digest: 'dg1p', text: '第一天聊了游戏和天气', scope: 'group' }];
      }
      if (bookName === 'private' && range.start <= at2 && at2 < range.end) {
        return [{ id: 'e2', digest: 'dg2', text: '第二天私密内容', scope: 'private' }];
      }
      return [];
    },
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => writeTime,
    async write(messages, _sig, bookName) {
      if (shouldFail) throw Object.assign(new Error('mock offline'), { diaryCode: 'model-unavailable', diaryDetail: 'mock offline' });
      const body = JSON.parse(messages[1].content[0].text);
      written.push({ bookName, text: body[0].text });
      if (body[0].text.includes('第一天')) await firstGate;
      return { title: '标题-' + bookName, body: '正文：' + body[0].text, used: [1] };
    },
  });

  // 先把 d1 的 public 标为 empty，然后跑 d1 private 并卡在 firstGate
  diary.save(d1, 'public', 'empty');
  const pFirst = diary.run(d1, 'private', { manual: true });
  const pQueued = diary.run(d2, 'private', { manual: true });
  assert.equal(book(diary.view(d2), 'private').status, 'writing', '排队中的日期也应呈现 writing 状态');

  releaseFirst();
  const [v1, v2] = await Promise.all([pFirst, pQueued]);
  assert.equal(book(v1, 'private').status, 'ready');
  assert.equal(book(v2, 'private').status, 'ready');

  // manual both 模式：补写 d1 的 empty public 本，并跳过已经 ready 的 d1 private 本
  const callsBeforeBoth = written.length;
  const vBoth = await diary.run(d1, undefined, { manual: true, force: false });
  assert.equal(book(vBoth, 'public').status, 'ready');
  assert.equal(book(vBoth, 'private').status, 'ready');
  assert.equal(written.length, callsBeforeBoth + 1, 'both 模式只应补写未就绪的 public 本');

  // force 重写失败时抛出错误，且不破坏原 ready 日记
  shouldFail = true;
  await assert.rejects(() => diary.run(d1, 'private', { manual: true, force: true }), error => error?.diaryCode === 'model-unavailable' && /mock offline/.test(error.message));
  assert.equal(diary.row(d1, 'private').status, 'ready');
  assert.equal(diary.row(d1, 'private').title, '标题-private');
});

test('当晚写当天模式：白天手动补写得 empty 后，到达计划时间有新素材时自动补写且无素材日停止重试', async t => {
  const { store } = await fixture(t);
  const targetDay = '2026-11-28';
  const scheduleTs = Date.parse('2026-11-28T23:05:00+08:00');
  let now = Date.parse('2026-11-28T10:00:00+08:00');
  let hasPrivateMaterial = false;
  let writeCalls = 0;

  const diary = new Diary({
    store,
    readSource: bookName => (bookName === 'private' && hasPrivateMaterial
      ? [{ id: 'ev-night', digest: 'dg-night', text: '晚上主人回来说今天忙完了', scope: 'private', occurredAt: Date.parse('2026-11-28T18:00:00+08:00') }]
      : []),
    verifySource: () => true,
    snapshot: () => ({}),
    now: () => now,
    async write(_messages, _sig, bookName) {
      writeCalls++;
      return { title: '补检日记-' + bookName, body: '晚点终于补上了。', used: [1] };
    },
  });
  diary.setSchedule({ time: '23:05', mode: 'same-day' });

  // 10:00 手动补写：无素材 -> empty 且记录 recheckAt 为 23:05
  const early = await diary.run(targetDay, 'private', { manual: true });
  assert.equal(book(early, 'private').status, 'empty');
  assert.equal(book(early, 'private').recheckAt, scheduleTs);

  // 20:00 来了新素材，先把最近 7 天旧日期标记 empty 以便聚焦验证今天；计划时间前 tick 不提前触发今天
  hasPrivateMaterial = true;
  now = Date.parse('2026-11-28T20:00:00+08:00');
  for (const prevDate of diaryDates(now, '23:05', 'same-day')) {
    diary.save(prevDate, 'public', 'empty');
    diary.save(prevDate, 'private', 'empty');
  }
  assert.equal(diary.tick(), undefined);
  assert.equal(writeCalls, 0);

  // 23:05 到点后 tick 自动复检并写出私密日记；public 仍无素材则重新落成无 recheckAt 的 empty
  now = scheduleTs;
  await diary.tick();
  assert.equal(writeCalls, 1);
  const doneView = diary.view(targetDay);
  assert.equal(book(doneView, 'private').status, 'ready');
  assert.equal(book(doneView, 'private').title, '补检日记-private');
  assert.equal(book(doneView, 'public').status, 'empty');
  assert.equal(book(doneView, 'public').recheckAt, undefined);

  // 23:10 再 tick：确实无素材的 public 不应重复重试
  now = scheduleTs + 5 * 60000;
  assert.equal(diary.tick(), undefined);
  assert.equal(writeCalls, 1);
});
