const labels = { connected: '已连接', waiting: '等待连接', paused: '已暂停', disabled: '未启用', error: '连接异常' };
let activeApi;

export async function activate(api) {
  const status = () => api.builtin?.getDesktopStatus?.() ?? { state: 'disabled' };
  api.registerPlatform?.({ id: 'coopanion', name: 'Coopanion 桌宠', status });
  api.panels.register({
    id: 'coopanion-status',
    mode: 'declarative',
    title: 'Coopanion 桌宠接入',
    description: '在本机安装 Coopanion 并完成登记后，启动桌宠客户端。若刚完成登记，请重新加载此扩展。',
    cards: [
      { id: 'state', title: '连接状态', field: 'stateLabel' },
      { id: 'last-seen', title: '最近连接', field: 'lastSeen' },
    ],
    actions: [
      { id: 'pauseDesktop', label: '暂停桌宠' },
      { id: 'resumeDesktop', label: '恢复桌宠' },
    ],
    getData() {
      const { state, lastSeenAt, error, registered } = status();
      return {
        state, lastSeenAt, error,
        stateLabel: registered === false ? '等待本机登记' : labels[state],
        lastSeen: lastSeenAt ? new Date(lastSeenAt).toLocaleString('zh-CN') : '暂无连接记录',
      };
    },
    async onAction(action) {
      if (action !== 'pauseDesktop' && action !== 'resumeDesktop') throw new Error('未知桌宠操作');
      await api.builtin.controlDesktop(action);
      return { ok: true, message: action === 'pauseDesktop' ? '桌宠已暂停' : '桌宠已恢复' };
    },
  });
  await api.builtin?.startDesktop?.();
  activeApi = api;
  return deactivate;
}

export async function deactivate() {
  const api = activeApi;
  activeApi = undefined;
  await api?.builtin?.stopDesktop?.();
}
