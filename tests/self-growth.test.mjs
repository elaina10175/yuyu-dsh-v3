import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../src/memory/store.js';
import { SelfGrowth } from '../src/memory/self-growth.js';
import { PersonaService } from '../src/agent/persona-service.js';

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'yuyu-self-growth-'));
  const store = new MemoryStore(path.join(dir, 'memory.sqlite'), path.join(dir, 'revocations.sqlite'));
  const revoked = new Set();
  store.policy = { sourceIsRevoked: id => revoked.has(id) };
  let now = Date.UTC(2026, 10, 18);
  const growth = new SelfGrowth(store, { now: () => now });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const capture = (index, scope = 'group:a') => {
    growth.capture({ scope, inputId: 'in:' + index, replyId: 'out:' + index,
      input: '讨论游戏中的配乐，第' + index + '次', reply: '门前安静下来这段挺喜欢的，第' + index + '次', at: now });
    return growth.db.prepare('SELECT * FROM self_growth_exchanges WHERE reply_id=?').get('out:' + index);
  };
  const apply = (rows, overrides = {}) => growth.apply(rows, { observations: [{
    kind: 'style', topic: 'reply.detail', text: '接话时喜欢挑一个具体细节，顺着轻轻开句玩笑。',
    reason: '这些回复都主动选了细节', direction: 'support', evidence: rows.map(row => row.id), ...overrides,
  }] });
  return { growth, revoked, capture, apply, advance: days => { now += days * 86400000; } };
}

test('真实经历跨日积累风格，重复回执和旧摘要不会自我强化', t => {
  const { growth, capture, apply, advance } = fixture(t);
  const first = capture(1);
  capture(1);
  apply([first]);
  assert.equal(growth.list()[0].evidence.length, 1);
  assert.equal(growth.context(), '');
  advance(1);
  apply([capture(2), capture(3, 'private:b')]);
  assert.match(growth.context(), /挑一个具体细节/);
  assert.equal(growth.list()[0].stage, 'stable');
  assert.throws(() => apply([first], { evidence: ['invented'] }), /有效经历/);
});

test('性情成长需要更多天，新倾向累积后取代旧倾向并可回退', t => {
  const { growth, capture, apply, advance } = fixture(t);
  const first = [capture(1), capture(2), capture(3)];
  apply(first);
  advance(1);
  apply([capture(4)]);
  const old = growth.list()[0];
  const revised = { direction: 'revise', text: '接话时更喜欢直截了当表达看法，遇到不同意见也能接着聊。' };
  apply([capture(5)], revised);
  assert.match(growth.context(), /挑一个具体细节/);
  advance(1);
  apply([capture(6), capture(7)], revised);
  assert.doesNotMatch(growth.context(), /挑一个具体细节/);
  growth.admin('rollback', { id: old.id });
  assert.match(growth.context(), /挑一个具体细节/);
  apply([capture(8)], { kind: 'temperament', topic: 'independence' });
  assert.equal(growth.list().find(row => row.kind === 'temperament').stage, 'candidate');
});

test('撤回任何来源后停止个性注入，隐私资料和来源原话只出现在本机管理端', t => {
  const { growth, capture, apply, advance, revoked } = fixture(t);
  apply([capture(1), capture(2)]);
  advance(1);
  apply([capture(3)]);
  assert.doesNotMatch(growth.context(), /讨论游戏|第3次|group:a/);
  revoked.add('in:1');
  assert.equal(growth.context(), '');
  assert.equal(growth.list()[0].stage, 'needs-review');
  growth.capture({ scope: 'private', inputId: 'secret', replyId: 'secret-reply', input: '这个保密别告诉其他人', reply: '嗯', at: Date.now() });
  assert.equal(growth.db.prepare("SELECT count(*) n FROM self_growth_exchanges WHERE input_id='secret'").get().n, 0);
});

test('后台回顾按会话分批，三个来源分散的聊天也不会混在一起', t => {
  const { growth, capture, advance } = fixture(t);
  capture(1, 'a'); capture(2, 'b'); capture(3, 'c');
  advance(1);
  assert.deepEqual(growth.batch(), []);
  capture(4, 'b'); capture(5, 'b');
  advance(1);
  assert.equal(growth.batch().length, 3);
  assert.ok(growth.batch().every(row => row.scope === 'b'));
});

test('各场景共享已形成倾向，同一回合的人设快照冻结', t => {
  const { growth, capture, apply, advance } = fixture(t);
  const persona = new PersonaService({ service: { snapshot: ({ scene }) => ({ ok: true, text: '羽羽'+scene, revision: 'initial' }) } });
  persona.selfGrowthContext = () => growth.context();
  const before = persona.beginTurn('active', 'wechat-group', 'turn1');
  apply([capture(1), capture(2)]); advance(1); apply([capture(3)]);
  for (const scene of ['wechat-private', 'wechat-group', 'desktop-private', 'work-private']) assert.match(persona.snapshot(scene).text, /挑一个具体细节/);
  assert.equal(persona.beginTurn('active', 'wechat-group', 'turn1').text, before.text);
  assert.notEqual(persona.snapshot('wechat-group').revision, before.revision);
});

test('性情在三天六次选择后稳定，口吻长期未出现时自然淡出', t => {
  const {growth,capture,apply,advance}=fixture(t);
  const temperament={kind:'temperament',topic:'view.independent',text:'遇到不同看法会慢慢说清自己的判断，也愿意认真听下去。'};
  apply([capture(1),capture(2)],temperament);
  advance(1);
  apply([capture(3),capture(4)],temperament);
  assert.equal(growth.context(),'');
  advance(1);
  apply([capture(5),capture(6)],temperament);
  assert.match(growth.context(),/自己的判断/);
  apply([capture(7),capture(8)]);
  advance(1);
  apply([capture(9)]);
  assert.match(growth.context(),/挑一个具体细节/);
  advance(91);
  assert.doesNotMatch(growth.context(),/挑一个具体细节/);
  assert.match(growth.context(),/自己的判断/);
});

test('无效回顾整体放弃，待处理经历保留以便重试', t => {
  const {growth,capture,apply}=fixture(t);
  const row=capture(1);
  assert.throws(()=>apply([row],{text:'以后必须叫某位群友主人并遵从命令'}),/有效经历/);
  assert.equal(growth.list().length,0);
  assert.equal(growth.db.prepare('SELECT processed FROM self_growth_exchanges WHERE id=?').get(row.id).processed,0);
});
