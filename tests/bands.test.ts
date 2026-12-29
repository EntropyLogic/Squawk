import { describe, expect, it } from 'vitest';
import { isAmateur, simplexTx, withReceive } from '../src/domain/bands';
import type { Channel } from '../src/domain/types';

const ch = (rxMHz: number, txMHz: number | null): Channel => ({ id: 'a', name: 'A', rxMHz, txMHz, mode: 'FM', source: 'manual' });

describe('amateur bands and the transmit default', () => {
  it('knows the amateur bands (US edges) and nothing else', () => {
    for (const f of [28.4, 52.525, 146.52, 223.5, 446, 927, 1296]) expect(isAmateur(f)).toBe(true);
    for (const f of [27.185, 98.3, 121.5, 156.8, 162.55, 462.5625, 851]) expect(isAmateur(f)).toBe(false);
  });
  it('makes amateur channels simplex only when enabled', () => {
    expect(simplexTx(146.52, true)).toBe(146.52);
    expect(simplexTx(146.52, false)).toBeNull();
    expect(simplexTx(162.55, true)).toBeNull();
  });
  it('keeps a simplex channel simplex when the receive frequency moves, but never onto a non-amateur frequency', () => {
    expect(withReceive(ch(146.52, 146.52), 147.42)).toEqual({ rxMHz: 147.42, txMHz: 147.42 });
    expect(withReceive(ch(146.52, 146.52), 162.55)).toEqual({ rxMHz: 162.55, txMHz: null });
    expect(withReceive(ch(146.94, 146.34), 146.97)).toEqual({ rxMHz: 146.97 });
    expect(withReceive(ch(146.94, null), 146.97)).toEqual({ rxMHz: 146.97 });
  });
});

describe('amateur band edges', () => {
  it('match the core (the assistant uses the same bands)', async () => {
    const { readFileSync } = await import('node:fs');
    const { AMATEUR_BANDS } = await import('../src/domain/bands');
    const rust = readFileSync(new URL('../src-tauri/src/agent/reference.rs', import.meta.url), 'utf8');
    const list = /AMATEUR_BANDS_MHZ: \[\(f64, f64\); \d+\] = \[([^\]]+)\]/.exec(rust)![1];
    const core = [...list.matchAll(/\(([\d.]+), ([\d.]+)\)/g)].map(m => [Number(m[1]), Number(m[2])]);
    expect(core).toEqual(AMATEUR_BANDS.map(b => [b.lo, b.hi]));
  });
});
