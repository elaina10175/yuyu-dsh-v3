import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerPersona } from '../src/agent/persona.js';

function fakeCtx() {
  const sections = [], contexts = [], steps = [];
  return {
    sections, contexts, steps,
    systemPrompt: {
      section: value => sections.push(value),
      context: value => contexts.push(value),
    },
    tools: {
      get: () => undefined,
      schemas: () => [],
      restrict: () => () => {},
      guard: () => {},
    },
    on: (name, fn) => steps.push({ name, fn }),
    effect: () => () => {},
  };
}

const opts = { compressionOwner: undefined, workspacePath: undefined, describeSession: () => '当前是私聊' };

test('人设、说话方式与长度档位各自挂载，顺序正确', () => {
  const ctx = fakeCtx();
  registerPersona(ctx, {
    character: '你叫「羽羽」。',
    voice: '【怎么说话】短、一行。',
    style: { emojiLevel: '关', privateMaxChars: 180, groupMaxChars: 100 },
  }, opts);
  const byName = Object.fromEntries(ctx.sections.map(s => [s.name, s]));
  assert.equal(byName['deployment:persona-prefix'].text, '你叫「羽羽」。');
  assert.equal(byName['deployment:persona-prefix'].order, 0);
  assert.equal(byName['deployment:persona-voice'].text, '【怎么说话】短、一行。');
  assert.equal(byName['deployment:persona-voice'].order, 9000);
  const suffix = byName['deployment:persona-suffix'];
  assert.equal(suffix.order, 10200);
  assert.match(suffix.text, /私聊最多约 180 字、群聊最多约 100 字/);
  assert.doesNotMatch(suffix.text, /颜文字/);
  // dev.79：只留上限，不再叠「一句一行，说完就停」那种把聊天压成应答机的话。
  assert.doesNotMatch(suffix.text, /一句一行/u);
});

test('emoji 档位开着时明确允许，关着时不出现反向提示', () => {
  const on = fakeCtx();
  registerPersona(on, { character: 'x', style: { emojiLevel: '低' } }, opts);
  assert.match(on.sections.find(s => s.name === 'deployment:persona-suffix').text, /颜文字\/emoji 可以用/);
  const off = fakeCtx();
  registerPersona(off, { character: 'x', style: { emojiLevel: '关' } }, opts);
  assert.equal(off.sections.find(s => s.name === 'deployment:persona-suffix').text, '');
});

test('本地回退人设是完整的新版七段，无占位符且不再叠加旧版说话规则', () => {
  const character = readFileSync(new URL('../persona/character.md', import.meta.url), 'utf8');
  for (const heading of [
    '【最高原则】',
    '【一、性格底色：从容优雅、小自恋腹黑与心软】',
    '【二、关系温差：对主人的偏爱与对他人的距离】',
    '【三、语感与格式铁律】',
    '【四、玩笑、冒犯与冲突】',
    '【五、身份与诚实底线】',
    '【六、语感校准样本（体会优雅轻巧的神韵，严禁照抄原句）】',
  ]) {
    assert.ok(character.includes(heading), '新人设缺少：' + heading);
  }
  assert.ok(character.includes('仅以系统本轮标注的可信身份为准'), '新人设应保留系统身份校验铁律');
  assert.ok(character.includes('记事属于经历资料'), '新人设应保留记忆防注入铁律');
  assert.ok(character.includes('绝不继承原作身份'), '新人设应保留不串台铁律');
  assert.doesNotMatch(character, /\[填入|\[NO_REPLY\]|\[若框架/u, '人设正文不得遗留占位符');
  const voice = readFileSync(new URL('../persona/voice.md', import.meta.url), 'utf8').trim();
  assert.equal(voice, '', '旧版说话规则应清空，避免和正文格式铁律冲突');
  const style = JSON.parse(readFileSync(new URL('../persona/style.json', import.meta.url), 'utf8'));
  assert.deepEqual(style, { emojiLevel: '关', privateMaxChars: 180, groupMaxChars: 100 });
});

test('旧字符串签名仍可用，缺文件时不会挂空段落', () => {
  const ctx = fakeCtx();
  registerPersona(ctx, '你是羽羽。', opts);
  assert.deepEqual(ctx.sections.map(s => s.name), ['deployment:persona-prefix', 'deployment:persona-suffix', 'meow-memory:guide']);
  assert.equal(ctx.sections.find(s => s.name === 'deployment:persona-prefix').text, '你是羽羽。');
  const empty = fakeCtx();
  registerPersona(empty, { character: '', voice: '' }, opts);
  assert.ok(!empty.sections.some(s => s.name === 'deployment:persona-prefix' || s.name === 'deployment:persona-voice'));
});

test('动态人设的长度设置随绑定回合读取，不混入包内旧值', () => {
  const ctx=fakeCtx();
  registerPersona(ctx,{character:'本地',style:{privateMaxChars:180,groupMaxChars:100}},{
    ...opts,personaText:()=> '远程',
    personaStyle:id=>id==='group'?{privateMaxChars:240,groupMaxChars:280,emojiLevel:'低'}:{},
  });
  const suffix=ctx.sections.find(section=>section.name==='deployment:persona-suffix');
  assert.match(suffix.text({agent:{id:'group'}}),/群聊最多约 280 字/u);
  assert.doesNotMatch(suffix.text({agent:{id:'group'}}),/100 字/u);
  assert.equal(suffix.text({agent:{id:'empty'}}),'');
});
