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

test('仅微信绑定和群聊限制专用工作区，普通聊天仍过滤 meow 注入', async () => {
  function step(groupConversation) {
    const ctx = fakeCtx();
    registerPersona(ctx, { character: 'x' }, { workspacePath: process.cwd(), groupConversation, isWechatSession: id => id === 'wx' });
    const hook = ctx.steps.find(s => s.name === 'agent/pre-step').fn;
    return id => hook({ agent: { session: { id, header: { cwd: import.meta.dirname } } } },
      async () => ({ kind: 'enter', messages: [{ source: { kind: 'plugin:meow-memory' } }, { text: '你好' }] }));
  }
  const chat = step(false);
  assert.deepEqual((await chat('daily')).messages, [{ text: '你好' }]);
  await assert.rejects(chat('wx'), /专用工作区/);
  await assert.rejects(step(true)('group'), /专用工作区/);
});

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

test('名字与称呼按回合生效，未配置的字段不追加提示', () => {
  const ctx = fakeCtx();
  registerPersona(ctx, 'x', { ...opts, personaStyle: id => id === 'owner'
    ? { botName: ' 鲸鲸 ', ownerTitle: ' 船长 ' } : { ownerTitle: '' } });
  const suffix = ctx.sections.find(s => s.name === 'deployment:persona-suffix');
  assert.equal(suffix.text({ agent: { id: 'owner' } }), '【你的名字】你叫「鲸鲸」。【对主人的称呼】称呼主人为「船长」。');
  assert.equal(suffix.text({ agent: { id: 'free' } }), '【对主人的称呼】不固定喊「主人」，直接按对方微信备注或自然称呼。');
});

test('本地小鲸鱼人设包含十节正文，无占位符，语气文件为空且长度档位不变', () => {
  const character = readFileSync(new URL('../persona/character.md', import.meta.url), 'utf8');
  assert.deepEqual(character.match(/^## .+$/gmu), [
    '## 一、你的性格', '## 二、最重要的行为原则', '## 三、你的语言风格', '## 四、禁用机器腔',
    '## 五、表达节奏', '## 六、你的日记规则', '## 七、你如何与网友互动',
    '## 八、让性格保持一致但允许变化', '## 九、拒绝机械化输出', '## 十、你的底层信念',
  ]);
  assert.match(character, /你是生活在互联网里的小鲸鱼/u);
  assert.match(character, /嘴硬，明明有点在意/u);
  assert.match(character, /不要凭空捏造记忆/u);
  assert.match(character, /现在去冲浪吧。\s*$/u);
  assert.doesNotMatch(character, /—|\[填入|\[NO_REPLY\]|\[若框架|\{\{|TODO/u);
  const voice = readFileSync(new URL('../persona/voice.md', import.meta.url), 'utf8');
  assert.equal(voice, '', '旧版说话规则应清空，避免和正文格式铁律冲突');
  const style = JSON.parse(readFileSync(new URL('../persona/style.json', import.meta.url), 'utf8'));
  assert.deepEqual(style, { botName: '小鲸鱼', ownerTitle: '主人', emojiLevel: '关', privateMaxChars: 100, groupMaxChars: 60 });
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
