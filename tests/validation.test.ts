import { describe, expect, it } from 'vitest';
import { DEMO_PROFILE } from '../src/domain/fixtures';
import { canWriteToPhysicalRadio, validateChannel, validateProfile } from '../src/domain/validation';

describe('radio profile safety', () => {
  it('defaults to no physical hardware writing', () => expect(canWriteToPhysicalRadio()).toBe(false));
  it('uses null TX in demo fixtures', () => expect(DEMO_PROFILE.channels.every(c => c.txMHz === null)).toBe(true));
  it('accepts a valid local fixture', () => expect(validateProfile(DEMO_PROFILE).filter(i => i.level === 'error')).toEqual([]));
  it('rejects missing DMR fields', () => expect(validateChannel({ id: 'a', name: 'DMR', rxMHz: 145, txMHz: null, mode: 'DMR', source: 'manual' }).some(i => i.level === 'error')).toBe(true));
  it('flags any transmit frequency for manual review', () => expect(validateChannel({ id: 'a', name: 'TX', rxMHz: 145.5, txMHz: 146.5, mode: 'FM', source: 'manual' }).some(i => i.code === 'channel.tx-review')).toBe(true));
  it('rejects invalid frequencies', () => expect(validateChannel({ id: 'a', name: 'RX', rxMHz: -1, txMHz: null, mode: 'FM', source: 'manual' }).some(i => i.code === 'channel.rx')).toBe(true));
  it('rejects nonexistent channels referenced by a zone', () => {
    const profile = structuredClone(DEMO_PROFILE);
    profile.zones[0].channelIds = ['nonexistent'];
    expect(validateProfile(profile).some(i => i.code === 'zone.bad-reference')).toBe(true);
  });
});
