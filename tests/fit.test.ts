import { describe, expect, it } from 'vitest';
import { fitReport, type SendFeatures } from '../src/domain/fit';
import type { Channel } from '../src/domain/types';

const ch = (id: string, rxMHz: number, over: Partial<Channel> = {}): Channel => ({ id, name: id, rxMHz, txMHz: null, mode: 'FM', source: 'manual', ...over });
const bf: SendFeatures = { memoryBounds: [0, 2], validModes: ['FM', 'NFM'], validBands: [[136_000_000, 174_000_000], [400_000_000, 520_000_000]], validNameLength: 7 };

describe('list fit against a radio model', () => {
  it('counts memories, flags what will not fit and names that get shortened', () => {
    const r = fitReport([ch('a', 146.52), ch('dmr', 441, { mode: 'DMR' }), ch('six', 52.525), ch('long-name-here', 446), ch('b', 162.55, { mode: 'NFM' }), ch('c', 147.0)], bf);
    expect(r.capacity).toBe(3);
    expect(r.problems.get('dmr')).toMatch(/no DMR mode/);
    expect(r.problems.get('six')).toMatch(/outside this radio's receive range/);
    expect(r.problems.get('c')).toMatch(/no memory left: the radio holds 3/);
    expect(r.used).toBe(3);
    expect(r.shortened).toBe(1);
  });
});
