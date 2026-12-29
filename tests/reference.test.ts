import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CALLING, callingChannel } from '../src/domain/reference';
import { validateChannel } from '../src/domain/validation';

describe('calling frequencies', () => {
  it('match the core reference list exactly', () => {
    const rust = readFileSync(new URL('../src-tauri/src/agent/reference.rs', import.meta.url), 'utf8');
    const core = [...rust.matchAll(/set: "calling", name: "([^"]+)", mhz: ([\d.]+), mode: "([A-Z]+)"/g)].map(m => ({ name: m[1], mhz: Number(m[2]), mode: m[3] }));
    expect(core).toEqual(CALLING.map(c => ({ name: c.name, mhz: c.mhz, mode: 'FM' })));
  });
  it('make valid receive-only channels', () => {
    for (const c of CALLING) {
      const ch = callingChannel(c, 'x');
      expect(ch.txMHz).toBeNull();
      expect(validateChannel(ch).filter(i => i.level === 'error')).toEqual([]);
    }
  });
});
