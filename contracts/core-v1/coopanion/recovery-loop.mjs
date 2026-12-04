import assert from 'node:assert/strict';

/** Keep recovered delivery IDs in the host's own deduplication and watermark sets. */
export function patchRecoveryLoop(source) {
  const declaration = '  private requeueUndelivered(): void {';
  const original = 'const inSession = new Set<number>();';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  assert.equal(source.split(declaration).length, 2, 'Unrecognized Coopanion recovery method');
  assert.equal(source.split(original).length, 2, 'Unrecognized Coopanion recovery set');
  // Put the public method before the recovery method's doc comment.
  const comment = source.lastIndexOf('  /**', source.indexOf(declaration));
  assert.ok(comment >= 0, 'Missing Coopanion recovery method documentation');
  const restore = [
    '  restoreSessionDeliveries(cursors: readonly number[]): void {',
    '    for (const cursor of cursors) this.deliveredCursors.add(cursor);',
    '  }', '', '',
  ].join(eol);
  return (source.slice(0, comment) + restore + source.slice(comment))
    .replace(original, 'const inSession = new Set<number>(this.deliveredCursors);');
}
