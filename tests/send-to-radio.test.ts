import { describe, expect, it } from 'vitest';
import { applySend, planSend, type SendFeatures } from '../src/domain/sendToRadio';
import { validateProfile } from '../src/domain/validation';
import type { Channel, RadioProfile } from '../src/domain/types';

const ch = (id: string, rxMHz: number, over: Partial<Channel> = {}): Channel => ({ id, name: id, rxMHz, txMHz: null, mode: 'FM', source: 'manual', ...over });
const radio = (channels: Channel[]): RadioProfile => ({
  schemaVersion: 3, id: 'radio-1', name: 'Baofeng', revision: 4, targetRadioModel: 'Baofeng_BF-F8HP', channels, zones: [], contacts: [], radioIds: [], groupLists: [], updatedAt: '2026-11-22T00:00:00Z',
} as unknown as RadioProfile);
// A BF-F8HP-like radio: memories 0–127, FM/NFM, 136–174 and 400–520 MHz (in Hz, as CHIRP reports), 7-character names.
const bf: SendFeatures = { memoryBounds: [0, 127], validModes: ['FM', 'NFM'], validBands: [[136_000_000, 174_000_000], [400_000_000, 520_000_000]], validNameLength: 7 };

describe('send to radio', () => {
  it('puts each copy in the lowest free memory inside the radio range', () => {
    const target = radio([ch('a', 146.0, { slot: 0 }), ch('b', 147.0, { slot: 1 }), ch('c', 445.0, { slot: 3 })]);
    const rows = planSend([ch('x', 162.55, { mode: 'NFM' }), ch('y', 446.0)], target, bf);
    expect(rows.map(r => r.slot)).toEqual([2, 4]);
    expect(rows.every(r => !r.skip)).toBe(true);
  });

  it('skips what the radio cannot hold, and says why', () => {
    const target = radio([ch('a', 146.52, { slot: 5 })]);
    const rows = planSend([
      ch('dup', 146.52),                     // already there
      ch('dmr', 441.0, { mode: 'DMR' }),     // no DMR on this radio
      ch('fm', 98.3, { mode: 'NFM' }),       // broadcast band, outside 136–174 / 400–520
      ch('ok', 145.5),
      ch('ok-again', 145.5),                 // a duplicate within the same send
    ], target, bf);
    expect(rows.map(r => r.skip ?? r.slot)).toEqual(['already on this radio (memory 5)', 'this radio has no DMR mode', '98.3000 MHz is outside this radio\'s receive range', 0, 'already on this radio']);
  });

  it('stops when the radio is full', () => {
    const full = radio(Array.from({ length: 3 }, (_, i) => ch(`m${i}`, 146 + i / 10, { slot: i })));
    const rows = planSend([ch('x', 147.5), ch('y', 147.6)], full, { ...bf, memoryBounds: [0, 3] });
    expect(rows.map(r => r.skip ?? r.slot)).toEqual([3, 'no free memory left on this radio']);
  });

  it('never adds a transmit frequency, keeps one the user set, and drops links into the other profile', () => {
    const rows = planSend([ch('rx', 162.4, { mode: 'NFM' }), ch('rpt', 147.0, { txMHz: 147.6, rxSquelch: { type: 'ctcss', hz: 100 }, contactId: 'c1', groupListId: 'g1' })], radio([]), bf);
    expect(rows[1].notes.join(' ')).toMatch(/transmits too; the write preview lists it/);
    const next = applySend(radio([]), rows, (() => { let n = 0; return () => `new-${n++}`; })());
    expect(next.revision).toBe(5);
    expect(next.channels.map(c => [c.id, c.slot, c.txMHz])).toEqual([['new-0', 0, null], ['new-1', 1, 147.6]]);
    expect(next.channels[1]).not.toHaveProperty('contactId');
    expect(next.channels[1]).not.toHaveProperty('groupListId');
    expect(next.channels[1].rxSquelch).toEqual({ type: 'ctcss', hz: 100 });
    expect(validateProfile(next).filter(i => i.level === 'error')).toEqual([]);
  });

  it('notes names the radio will shorten', () => {
    const [row] = planSend([ch('National Calling', 146.52)], radio([]), bf);
    expect(row.notes[0]).toMatch(/keeps 7 characters/);
  });
});
