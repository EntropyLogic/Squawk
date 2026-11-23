import { describe, expect, it } from 'vitest';
import { channelFromRepeater, listenMode } from '../src/domain/repeaterChannel';
import { validateChannel } from '../src/domain/validation';

const rec = (over: Partial<Parameters<typeof channelFromRepeater>[0]> = {}) => ({ name: 'Club 2m', callsign: 'T9ABC', outputHz: 146_940_000, outputToneHz: 100, mode: 'FM', ...over });

describe('channel from a repeater record', () => {
  it('listens on the output, named by callsign, with the output tone and never a transmit frequency', () => {
    const out = channelFromRepeater(rec(), 'id-1')!;
    expect(out.channel).toEqual({ id: 'id-1', name: 'T9ABC', rxMHz: 146.94, txMHz: null, mode: 'FM', source: 'import', rxSquelch: { type: 'ctcss', hz: 100 } });
    expect(out.notes).toEqual([]);
    expect(validateChannel(out.channel).filter(i => i.level === 'error')).toEqual([]);
  });

  it('leaves off a non-standard tone instead of making an invalid channel', () => {
    const out = channelFromRepeater(rec({ outputToneHz: 101.3 }), 'id-2')!;
    expect(out.channel.rxSquelch).toBeUndefined();
    expect(out.notes[0]).toMatch(/not a standard CTCSS tone/);
  });

  it('falls back to the record name, and refuses digital modes', () => {
    expect(channelFromRepeater(rec({ callsign: null }), 'x')!.channel.name).toBe('Club 2m');
    expect(channelFromRepeater(rec({ mode: 'DMR' }), 'x')).toBeNull();
    expect(listenMode(' nfm ')).toBe('NFM');
  });
});
