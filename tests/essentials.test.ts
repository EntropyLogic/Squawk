import { describe, expect, it } from 'vitest';
import { buildEssentials, type EssentialRepeater, type EssentialsInput } from '../src/domain/essentials';
import { validateProfile } from '../src/domain/validation';
import type { RadioProfile } from '../src/domain/types';
import type { SendFeatures } from '../src/domain/fit';

const rpt = (callsign: string, mhz: number, km: number, over: Partial<EssentialRepeater> = {}): EssentialRepeater =>
  ({ name: callsign, callsign, outputHz: Math.round(mhz * 1e6), outputToneHz: null, mode: 'FM', location: 'Springfield, IL', distanceKm: km, ...over });
const ids = () => { let n = 0; return () => `e${n++}`; };
const base = (over: Partial<EssentialsInput> = {}): EssentialsInput => ({
  bands: ['2m', '70cm'], include: { weather: true, calling: true, repeaters: true }, perBand: 2, features: null, newId: ids(),
  weather: [
    { channel: 'WX2', mhz: 162.4, callsign: 'WXZ01', site: 'Springfield, IL', distanceKm: 17.5, reception: 'good' },
    { channel: 'WX5', mhz: 162.45, callsign: 'WXZ02', site: 'Decatur, IL', distanceKm: 61, reception: 'fair' },
    { channel: 'WX1', mhz: 162.55, callsign: 'WXZ03', site: 'Far, IL', distanceKm: 140, reception: 'weak' },
  ],
  repeaters: {
    '2m': [rpt('T9AAA', 146.94, 1, { outputToneHz: 100 }), rpt('T9DMR', 145.5, 2, { mode: 'DMR' }), rpt('T9BBB', 147.09, 9), rpt('T9CCC', 145.29, 12)],
    '70cm': [rpt('T9AAA', 444.1, 1.5), rpt('T9EEE', 442.9, 20)],
  },
  ...over,
});
const asProfile = (plan: ReturnType<typeof buildEssentials>): RadioProfile => ({ schemaVersion: 3, id: 'list-x', name: 'Home', revision: 1, targetRadioModel: null, channels: plan.items.map(i => i.channel), zones: plan.zones, contacts: [], radioIds: [], groupLists: [], updatedAt: '2026-11-23T00:00:00Z' });

describe('essentials for my area', () => {
  it('weather (best + backup), calling for the bands, and the closest analog repeaters per band, in zones', () => {
    const plan = buildEssentials(base());
    expect(plan.items.map(i => i.channel.name)).toEqual(['WX2 162.400', 'WX5 162.450', '2m Call 146.520', '70cm Call 446.000', 'T9AAA 2m', 'T9BBB', 'T9AAA 70cm', 'T9EEE']);
    expect(plan.items[0].best).toBe(true);
    expect(plan.zones.map(z => [z.name, z.channelIds.length])).toEqual([['Weather', 2], ['Calling', 2], ['2m repeaters', 2], ['70cm repeaters', 2]]);
    expect(plan.items.every(i => i.channel.txMHz === null)).toBe(true);
    expect(plan.items.find(i => i.channel.name === 'T9AAA 2m')!.channel.rxSquelch).toEqual({ type: 'ctcss', hz: 100 });
    expect(validateProfile(asProfile(plan)).filter(i => i.level === 'error')).toEqual([]);
  });

  it('follows the choices: no repeaters, other bands, a weak backup is skipped', () => {
    const plan = buildEssentials(base({ bands: ['6m'], include: { weather: true, calling: true, repeaters: false } }));
    expect(plan.items.map(i => i.channel.name)).toEqual(['WX2 162.400', 'WX5 162.450', '6m Call 52.525']);
    expect(buildEssentials(base({ weather: [base().weather[0], { ...base().weather[1], reception: 'weak' }] })).items.filter(i => i.kind === 'weather')).toHaveLength(1);
  });

  it('leaves out what the chosen radio cannot hold, and says why', () => {
    const bf: SendFeatures = { memoryBounds: [0, 4], validModes: ['FM', 'NFM'], validBands: [[136_000_000, 174_000_000], [400_000_000, 520_000_000]], validNameLength: 7 };
    const plan = buildEssentials(base({ bands: ['2m', '70cm', '6m'], features: bf }));
    expect(plan.items).toHaveLength(5);
    expect(plan.leftOut.find(l => l.name === '6m Call 52.525')!.reason).toMatch(/outside this radio's receive range/);
    expect(plan.leftOut.some(l => /no memory left: the radio holds 5/.test(l.reason))).toBe(true);
  });

  it('works with nothing but weather when there are no repeater lists or area', () => {
    expect(buildEssentials(base({ repeaters: {}, weather: [] })).items.map(i => i.kind)).toEqual(['calling', 'calling']);
  });
});

describe('essentials with the amateur transmit default', () => {
  it('calling channels are simplex, repeaters use their listed input, weather stays receive-only', () => {
    const withInput = base({ repeaters: { '2m': [{ ...base().repeaters['2m']![0], inputHz: 146_340_000, accessToneHz: 100 }] , '70cm': [] }, transmit: true });
    const plan = buildEssentials(withInput);
    const by = (n: string) => plan.items.find(i => i.channel.name === n)!.channel;
    expect(by('WX2 162.400').txMHz).toBeNull();
    expect(by('2m Call 146.520').txMHz).toBe(146.52);
    expect(by('T9AAA')).toMatchObject({ txMHz: 146.34, txSquelch: { type: 'ctcss', hz: 100 } });
    expect(validateProfile(asProfile(plan)).filter(i => i.level === 'error')).toEqual([]);
  });
});
