import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/agent/index.js';

// 羽羽的 agent 预设：宿主脚手架要裁掉，她自己的模式/记忆段要留下。
const SCAFFOLDING = ['harness:identity', 'mcp-resource-servers', 'ui:deliverable-file-references', 'harness:source', 'app:web-surface'];

function fakeCtx() {
  const sections = [], contexts = [], suppressed = [], registered = [];
  return {
    sections, contexts, suppressed, registered,
    yuyu: {
      memoryEnabled: false,
      workspacePath: undefined,
      personaText: undefined,
      describeSession: () => '当前是私聊',
    },
    systemPrompt: {
      section: value => sections.push(value),
      context: value => contexts.push(value),
      suppressRuntimeContext: () => { suppressed.push(true); },
    },
    tools: {
      get: () => undefined,
      schemas: () => [],
      register: tool => { registered.push(tool); return () => {}; },
      restrict: () => () => {},
      guard: () => {},
    },
    on: () => () => {},
    effect: () => () => {},
  };
}

test('羽羽域遮蔽宿主脚手架，并关掉每回合的通用 runtime context', () => {
  const ctx = fakeCtx();
  apply(ctx, {});
  const byName = Object.fromEntries(ctx.sections.map(s => [s.name, s]));
  for (const name of SCAFFOLDING) {
    assert.ok(byName[name], `${name} 应被同名空段遮蔽`);
    assert.equal(byName[name].text, '', `${name} 的遮蔽段应为空，才不会出现在提示词里`);
    assert.equal(byName[name].interpolate, false);
  }
  assert.equal(ctx.suppressed.length, 1, '应调用一次 suppressRuntimeContext');
});

test('人设段照常挂载，裁脚手架不碰人设文件', () => {
  const ctx = fakeCtx();
  apply(ctx, {});
  const byName = Object.fromEntries(ctx.sections.map(s => [s.name, s]));
  assert.ok(byName['deployment:persona-prefix'].text.length > 0);
  assert.equal(byName['deployment:persona-prefix'].order, 0);
  assert.equal(byName['deployment:persona-suffix'].order, 10200);
});

test('她自己依赖的动态上下文标了 required，抑制后仍会送达', () => {
  const ctx = fakeCtx();
  apply(ctx, {});
  const byName = Object.fromEntries(ctx.contexts.map(c => [c.name, c]));
  assert.equal(byName['yuyu:mode'].required, true);
  assert.equal(byName['yuyu:memory'], undefined, '记忆没开时不应注册记忆段');
});

test('长期记忆开启时 yuyu:memory 也标 required，工具照旧注册', () => {
  const ctx = fakeCtx();
  ctx.yuyu.memoryEnabled = true;
  apply(ctx, {});
  const byName = Object.fromEntries(ctx.contexts.map(c => [c.name, c]));
  assert.equal(byName['yuyu:memory'].required, true);
  assert.deepEqual(ctx.registered.map(t => t.name), ['yuyu_memory_search', 'yuyu_memory_candidate']);
});
