import { describe, expect, it } from 'vitest';
import { adaptForModel, buildTeamPlan, chirpCsv, DEFAULT_TACTICAL, teamCardHtml, transmitText } from '../src/domain/radioTeam';
import type { EssentialRepeater, EssentialWeather } from '../src/domain/essentials';
import type { Channel } from '../src/domain/types';

let n = 0;
const newId = () => `t-${++n}`;
const rpt = (callsign: string, outMHz: number, inMHz: number, tone: number, km: number): EssentialRepeater => ({
  name: callsign, callsign, outputHz: outMHz * 1e6, outputToneHz: null, mode: 'FM', inputHz: inMHz * 1e6, accessToneHz: tone, dcsCode: null, location: 'Springfield', distanceKm: km });
const wx: EssentialWeather[] = [{ channel: 'WX1', mhz: 162.55, callsign: 'KEC55', site: 'Springfield', distanceKm: 20, reception: 'good' },
  { channel: 'WX3', mhz: 162.475, callsign: 'WXJ75', site: 'Decatur', distanceKm: 60, reception: 'fair' }];
const input = { tactical: [...DEFAULT_TACTICAL], calling: ['2m', '70cm'] as ('2m' | '70cm')[], weather: wx, repeaters: { '2m': [rpt('W9ABC', 146.94, 146.34, 103.5, 8)], '70cm': [rpt('K9XYZ', 444.1, 449.1, 131.8, 15)] },
  repeatersPerBand: 3, includeWeather: true, transmit: true, newId };

describe('radio team plans', () => {
  it('numbers the channels once, in a fixed order, from data only', () => {
    const plan = buildTeamPlan(input);
    expect(plan.items.map(i => [i.number, i.channel.name, transmitText(i.channel)])).toEqual([
      [1, 'TAC 1', 'simplex'], [2, 'TAC 2', 'simplex'], [3, 'TAC 3', 'simplex'], [4, 'TAC 4', 'simplex'],
      [5, 'CALL2M', 'simplex'], [6, 'CALL70', 'simplex'],
      [7, 'W9ABC', '−0.600 (TX 146.340)'], [8, 'K9XYZ', '+5.000 (TX 449.100)'],
      [9, 'WX1', 'listen only'], [10, 'WX3', 'listen only'],
    ]);
    expect(plan.items[6].channel.txSquelch).toEqual({ type: 'ctcss', hz: 103.5 });
    expect(plan.zones.map(z => [z.name, z.channelIds.length])).toEqual([['Team', 6], ['Repeaters', 2], ['Weather', 2]]);
    expect(plan.problems).toEqual([]);
  });

  it('never transmits outside amateur bands, and not at all when the setting is off', () => {
    const plan = buildTeamPlan({ ...input, tactical: [147.42, 162.55, 147.42] });
    expect(plan.items.filter(i => i.kind === 'tactical').map(i => i.channel.rxMHz)).toEqual([147.42]);
    expect(plan.problems).toHaveLength(2);
    const off = buildTeamPlan({ ...input, transmit: false });
    expect(off.items.every(i => i.channel.txMHz === null)).toBe(true);
  });

  it('writes CHIRP CSV: duplex, offset, tones and listen-only channels', () => {
    const plan = buildTeamPlan(input);
    const lines = chirpCsv(adaptForModel(plan.items.map(i => i.channel), null).rows).trim().split('\r\n');
    expect(lines[0]).toBe('Location,Name,Frequency,Duplex,Offset,Tone,rToneFreq,cToneFreq,DtcsCode,DtcsPolarity,RxDtcsCode,CrossMode,Mode,TStep,Skip,Power,Comment,URCALL,RPT1CALL,RPT2CALL,DVCODE');
    expect(lines[1]).toBe('1,TAC 1,147.420000,,0.000000,,88.5,88.5,023,NN,023,Tone->Tone,FM,5.00,,,,,,,');
    expect(lines[7].split(',').slice(0, 7)).toEqual(['7', 'W9ABC', '146.940000', '-', '0.600000', 'Tone', '103.5']);
    expect(lines[9].split(',').slice(0, 6)).toEqual(['9', 'WX1', '162.550000', 'off', '0.000000', '']);
    const sq = (ch: Partial<Channel>): Channel => ({ id: 'x', name: 'X', rxMHz: 146.52, txMHz: 146.52, mode: 'FM', source: 'manual', ...ch });
    const row = (ch: Channel) => chirpCsv([{ location: 1, channel: ch, name: ch.name }]).trim().split('\r\n')[1].split(',');
    expect(row(sq({ txSquelch: { type: 'ctcss', hz: 100 }, rxSquelch: { type: 'ctcss', hz: 100 } })).slice(5, 8)).toEqual(['TSQL', '100.0', '100.0']);
    expect(row(sq({ txSquelch: { type: 'dcs', code: 23, polarity: 'N' }, rxSquelch: { type: 'dcs', code: 23, polarity: 'N' } })).slice(5, 11)).toEqual(['DTCS', '88.5', '88.5', '023', 'NN', '023']);
    expect(row(sq({ rxSquelch: { type: 'ctcss', hz: 127.3 } })).slice(5, 12)).toEqual(['Cross', '88.5', '127.3', '023', 'NN', '023', '->Tone']);
    expect(row(sq({ txMHz: 223.5 })).slice(3, 5)).toEqual(['split', '223.500000']);
    expect(row(sq({ name: 'A, "quoted"' }))[1]).toBe('"A');   // the field is quoted, so it carries its comma
  });

  it('fits each radio model: memory N for channel N, names shortened, what does not fit left out with a reason', () => {
    const plan = buildTeamPlan(input).items.map(i => i.channel);
    const twoMeterOnly = adaptForModel(plan, { memoryBounds: [0, 127], validModes: ['FM', 'NFM'], validBands: [[136e6, 174e6]], validNameLength: 5 });
    expect(twoMeterOnly.start).toBe(1);
    expect(twoMeterOnly.rows.map(r => [r.location, r.name])).toEqual([[1, 'TAC 1'], [2, 'TAC 2'], [3, 'TAC 3'], [4, 'TAC 4'], [5, 'CALL2'], [7, 'W9ABC'], [9, 'WX1'], [10, 'WX3']]);
    expect(twoMeterOnly.leftOut.map(l => l.channel.name)).toEqual(['CALL70', 'K9XYZ']);
    expect(twoMeterOnly.shortened).toBe(1);
    const tiny = adaptForModel(plan, { memoryBounds: [1, 3], validModes: [], validBands: [], validNameLength: 8 });
    expect(tiny.rows).toHaveLength(3);
    expect(tiny.leftOut[0].reason).toBe('this radio has no memory 4');
  });

  it('prints a channel card with every channel by number, escaped', () => {
    const html = teamCardHtml('ERT <ops>', buildTeamPlan(input).items.map(i => i.channel), new Date('2026-11-24T00:00:00Z'));
    expect(html).toContain('ERT &lt;ops&gt;');
    expect(html).toContain('<td class="n">8</td><td class="name">K9XYZ</td><td class="f">444.1000</td>');
    expect(html).toContain('2026-11-24');
    expect(html).not.toMatch(/https?:\/\//);
  });
});
