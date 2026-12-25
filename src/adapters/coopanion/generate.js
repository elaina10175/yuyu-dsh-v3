import { setTimeout as delay } from 'node:timers/promises';
import { NativeSessions } from '../../harness/sessions.js';
import { sanitizeReplyText } from '../../text/reply-text.js';
import { stripMetaLines } from '../../text/meta-reply.js';
import { isSilenceToken } from '../../text/silence.js';

const RETRY_INSTRUCTION = '（刚才没接上。直接回复当前消息，只写要对用户说的话。）';

// The preset is shared with the private WeChat harness. Each desktop turn gets an
// independent session so revoked context cannot be restored from DSH history.
export function createDesktopGenerator(ctx, workspace, core, memorySources) {
  const sessions = new NativeSessions(ctx);

  async function attempt({ event, identity, snapshot, signal, recent = [] }, requestId, retry) {
    signal.throwIfAborted();
    const destination = core.identity?.coopanion(identity);
    const recalled = destination && await core.retrieval.recall({
      sessionId: 'desktop:' + identity.accountId, query: event.payload.text, destination, signal,
    });
    const memory = recalled && await memorySources.prepare(recalled, destination, signal);
    const sessionId = await sessions.createInWorkspace(workspace.id, signal);
    const cancel = () => Promise.resolve(ctx.sessionController.cancel({ sessionId })).catch(() => {});
    let cancellation;
    const onAbort = () => { cancellation = cancel(); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      core.persona.useTurnSnapshot(sessionId, snapshot.context.persona);
      await ctx.yuyu?.prepareExtensionContext?.(sessionId, {
        scope: 'desktop', chatType: 'desktop', isOwner: true, query: event.payload.text ?? '', signal,
      }).catch(() => '');
      const history=recent.length?'【本桌宠对话最近已显示的内容】\n'+recent.map(pair=>`用户：${pair.input}\n羽羽：${pair.reply}`).join('\n'):'';
      const text = [history, memory?.text, '【当前消息】\n'+event.payload.text, retry && RETRY_INSTRUCTION]
        .filter(Boolean).join('\n\n');
      await sessions.submit({ sessionId, requestId, text }, signal);
      for (;;) {
        const result = await sessions.final(sessionId, requestId, signal);
        if (result.status === 'ready') {
          const marker=result.text.match(/(?:^|\n)\[表情:(happy|sad|surprised|neutral)\]\s*$/u);
          const reply = stripMetaLines(sanitizeReplyText(result.text.replace(/(?:^|\n)\[表情:[^\]\n]{1,40}\]\s*$/u,'')));
          if (!reply || isSilenceToken(reply)) throw new Error('desktop.no-displayable-reply');
          return { text: reply, sourceFacts: memory?.sourceFacts,
            presentation: { expression: marker?.[1]??'neutral', speak: true } };
        }
        if (result.status === 'rejected') return { rejected: result.reason };
        await delay(150, undefined, { signal });
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      await cancellation;
      core.persona.endTurn(sessionId);
      ctx.yuyu?.clearExtensionContext?.(sessionId);
      try { await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true }); } catch {}
    }
  }

  return async input => {
    const requestId = 'yuyu-desktop:' + input.turnId;
    let result = await attempt(input, requestId, false);
    if (result.rejected === 'thinking-leak') {
      // Keep the same Core turn and deadline. Recheck memory in a clean session
      // so the rejected answer and earlier source checks cannot carry over.
      result = await attempt(input, requestId + ':r1', true);
    }
    if (result.rejected) throw new Error('desktop.generation-rejected');
    return result;
  };
}
