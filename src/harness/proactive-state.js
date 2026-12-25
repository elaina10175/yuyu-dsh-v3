import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileDurableAtomic } from '../host/atomic-file.js';

export const failureCooldownMs = count => ([0, 15, 60, 180][Math.min(count, 3)]) * 60_000;

export function proactiveState(dataDir, filename, defaults) {
  const file = path.join(dataDir, filename);
  let state = defaults;
  let loaded = false;
  return {
    get value() { return state; },
    async load() {
      if (!loaded) {
        try {
          const saved = JSON.parse(await readFile(file, 'utf8'));
          if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid proactive state');
          state = { ...defaults, ...saved };
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        loaded = true;
      }
      return state;
    },
    async save(next) {
      await writeFileDurableAtomic(file, JSON.stringify(next), { mode: 0o600 });
      state = next;
    },
  };
}
