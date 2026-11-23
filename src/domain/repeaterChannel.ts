/**
 * A channel on a repeater's output, from a record in the user's repeater lists. With
 * `transmit` (the amateur default, ADR-008), an amateur repeater also gets the record's input
 * frequency and access tone for transmitting; nothing is guessed: no input in the record
 * means receive-only. Tones become squelch settings only when they are standard CTCSS/DCS
 * values, so the channel always validates.
 */
import type { Channel, Mode } from './types';
import { isStandardDcs, isStandardTone } from './standards';
import { isAmateur } from './bands';

export interface RepeaterRecord {
  name: string; callsign: string | null; outputHz: number; outputToneHz: number | null; mode: string;
  /** Where the repeater listens (its input), as the list gives it. */
  inputHz?: number | null; accessToneHz?: number | null; dcsCode?: number | null;
}

const LISTEN: Record<string, Mode> = { FM: 'FM', NFM: 'NFM', AM: 'AM', WFM: 'WFM' };
/** The analog mode Squawk can listen with, or null for DMR and other digital modes. */
export const listenMode = (mode: string): Mode | null => LISTEN[mode.trim().toUpperCase()] ?? null;

export function channelFromRepeater(h: RepeaterRecord, id: string, transmit = false): { channel: Channel; notes: string[] } | null {
  const mode = listenMode(h.mode);
  if (!mode || !(h.outputHz > 0)) return null;
  const notes: string[] = [];
  const name = (h.callsign?.trim() || h.name.trim() || `${(h.outputHz / 1e6).toFixed(4)} MHz`).slice(0, 32);
  const channel: Channel = { id, name, rxMHz: Math.round(h.outputHz) / 1e6, txMHz: null, mode, source: 'import' };
  if (h.outputToneHz != null) {
    if (isStandardTone(h.outputToneHz)) channel.rxSquelch = { type: 'ctcss', hz: h.outputToneHz };
    else notes.push(`its output tone (${h.outputToneHz} Hz) is not a standard CTCSS tone, so no receive tone was set`);
  }
  if (transmit && h.inputHz && isAmateur(h.inputHz / 1e6) && isAmateur(channel.rxMHz)) {
    channel.txMHz = Math.round(h.inputHz) / 1e6;
    if (h.accessToneHz != null && isStandardTone(h.accessToneHz)) channel.txSquelch = { type: 'ctcss', hz: h.accessToneHz };
    else if (h.dcsCode != null && isStandardDcs(h.dcsCode)) channel.txSquelch = { type: 'dcs', code: h.dcsCode, polarity: 'N' };
    else if (h.accessToneHz != null) notes.push(`its access tone (${h.accessToneHz} Hz) is not a standard CTCSS tone, so no transmit tone was set`);
  }
  return { channel, notes };
}
