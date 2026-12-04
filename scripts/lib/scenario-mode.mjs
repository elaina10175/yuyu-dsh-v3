// 仅用于离线角色评测：把「当前场景身份」作为动态上下文注入，不参与生产。
// 生产里的身份来自宿主认证的 ledger 绑定（text-dispatcher.js:28）。
export const name = 'yuyu-scenario-mode';
export const inject = ['systemPrompt'];

export const state = { line: '' };

export function apply(ctx) {
  ctx.systemPrompt.context({
    name: 'yuyu:scenario', order: 301, interpolate: false,
    text: () => state.line,
  });
}
