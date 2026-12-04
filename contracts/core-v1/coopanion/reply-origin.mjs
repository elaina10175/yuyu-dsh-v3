import assert from 'node:assert/strict';

export function patchReplyOrigin(source) {
  const eol=source.includes('\r\n')?'\r\n':'\n';
  const replace=(from,lines)=>{
    assert.equal(source.split(from).length,2,'Unexpected desktop-pet world layout: '+from);
    source=source.replace(from,lines.join(eol));
  };
  replace('  private phase: RunPhase | null = null;',[
    '  private phase: RunPhase | null = null;',
    '  private memoryReplyTo: number | undefined;',
  ]);
  replace("    if (phase.state === 'idle') void this.closeActivity();",[
    "    if (phase.state === 'idle') {",
    '      this.memoryReplyTo = undefined;',
    '      void this.closeActivity();',
    '    }',
  ]);
  replace("  onEventsSettled(events: readonly EventEnvelope[], outcome: 'delivered' | 'discarded'): void {",[
    "  onEventsSettled(events: readonly EventEnvelope[], outcome: 'delivered' | 'discarded'): void {",
    "    if (outcome === 'delivered') {",
    '      const event = events.length === 1 ? events[0] : undefined;',
    "      this.memoryReplyTo = event?.origin === 'external' &&",
    "        ['desktop-pet.message','desktop-pet.speech','desktop-pet.answer'].includes(event.type) &&",
    "        typeof event.meta?.text === 'string' && event.meta.text.trim() && event.meta.dismissed !== true",
    '        ? event.cursor : undefined;',
    '    }',
  ]);
  replace("    void this.record({ kind: 'say', beats:",[
    '    const replyTo = this.memoryReplyTo;',
    "    if (beats.some(beat => beat.text)) this.memoryReplyTo = undefined;",
    "    void this.record({ kind: 'say', ...(replyTo === undefined ? {} : { replyTo }), beats:",
  ]);
  replace("    void this.record({ kind: 'ask', askId: id, question, options, own: allowOwn }, question);",[
    '    const replyTo = this.memoryReplyTo;',
    '    this.memoryReplyTo = undefined;',
    "    void this.record({ kind: 'ask', askId: id, question, options, own: allowOwn, ...(replyTo === undefined ? {} : { replyTo }) }, question);",
  ]);
  return source;
}
