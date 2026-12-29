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

describe('amateur transmit default (ADR-008)', () => {
  it('a repeater transmits on its listed input with its access tone, never a guessed one', () => {
    const out = channelFromRepeater(rec({ inputHz: 146_340_000, accessToneHz: 100 }), 'x', true)!;
    expect(out.channel).toMatchObject({ rxMHz: 146.94, txMHz: 146.34, txSquelch: { type: 'ctcss', hz: 100 } });
    expect(validateChannel(out.channel).filter(i => i.level === 'error')).toEqual([]);
    expect(channelFromRepeater(rec({ inputHz: null }), 'x', true)!.channel.txMHz).toBeNull();
    expect(channelFromRepeater(rec({ inputHz: 146_340_000 }), 'x', false)!.channel.txMHz).toBeNull();
    expect(channelFromRepeater(rec({ inputHz: 449_100_000, accessToneHz: null, dcsCode: 23, outputHz: 444_100_000 }), 'x', true)!.channel.txSquelch).toEqual({ type: 'dcs', code: 23, polarity: 'N' });
  });
  it('a repeater outside the amateur bands stays receive-only', () => {
    expect(channelFromRepeater(rec({ outputHz: 462_550_000, inputHz: 467_550_000 }), 'x', true)!.channel.txMHz).toBeNull();
  });
});
