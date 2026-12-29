import { describe, expect, it } from 'vitest';
import { copyIntoList, removeChannels } from '../src/domain/listCopy';
import { validateProfile } from '../src/domain/validation';
import { DEMO_PROFILE } from '../src/domain/fixtures';
import type { Channel, RadioProfile } from '../src/domain/types';

const ch = (id: string, rxMHz: number, over: Partial<Channel> = {}): Channel => ({ id, name: id, rxMHz, txMHz: null, mode: 'FM', source: 'manual', ...over });
const list = (channels: Channel[], over: Partial<RadioProfile> = {}): RadioProfile => ({ ...structuredClone(DEMO_PROFILE), id: 'list-a', name: 'Home', revision: 3, channels, zones: [], contacts: [], ...over });
const ids = () => { let n = 0; return () => `n${n++}`; };

describe('copying channels between lists', () => {
  it('copies with new ids, no slot and no links into the other list, skipping duplicates', () => {
    const target = list([ch('a', 146.52)]);
    const src = [ch('dup', 146.52), ch('x', 162.4, { mode: 'NFM', slot: 7 }), ch('dmr', 441, { mode: 'DMR', colorCode: 1, timeSlot: 2, contactId: 'c1', groupListId: 'g1', radioId: 'r1' }), ch('x2', 162.4, { mode: 'NFM' })];
    const r = copyIntoList(target, src, ids());
    expect(r.already).toBe(2);
    expect(r.copied.map(c => [c.id, c.name, c.slot])).toEqual([['n0', 'x', undefined], ['n1', 'dmr', undefined]]);
    expect(r.copied[1]).toMatchObject({ colorCode: 1, timeSlot: 2 });
    for (const k of ['contactId', 'groupListId', 'radioId']) expect(r.copied[1]).not.toHaveProperty(k);
    expect(r.next.revision).toBe(4);
    expect(validateProfile(r.next).filter(i => i.level === 'error')).toEqual([]);
  });
  it('keeps a transmit frequency only if one was set, and makes no revision when nothing is new', () => {
    const r = copyIntoList(list([]), [ch('rpt', 147, { txMHz: 147.6 }), ch('rx', 146.94)], ids());
    expect(r.copied.map(c => c.txMHz)).toEqual([147.6, null]);
    const none = copyIntoList(r.next, [ch('again', 146.94)], ids());
    expect([none.copied.length, none.already, none.next]).toEqual([0, 1, r.next]);
  });
  it('removing channels also removes them from zones, so the list stays valid', () => {
    const p = list([ch('a', 146.52), ch('b', 446)], { zones: [{ id: 'z', name: 'Local', channelIds: ['a', 'b'], channelIdsB: ['b'] }] });
    const after = { ...p, ...removeChannels(p, ['b']) };
    expect(after.zones[0]).toEqual({ id: 'z', name: 'Local', channelIds: ['a'], channelIdsB: [] });
    expect(validateProfile(after).filter(i => i.level === 'error')).toEqual([]);
  });
});
