/**
 * A receive-only channel on a repeater's output, from a record in the user's repeater lists.
 * Input frequency, offset and access tone are never turned into transmit settings (ADR-007);
 * the operator sets those after checking their licence. The output tone becomes the receive
 * tone only when it is one of the standard CTCSS tones, so the channel always validates.
 */
import type { Channel, Mode } from './types';
import { isStandardTone } from './standards';

export interface RepeaterRecord { name: string; callsign: string | null; outputHz: number; outputToneHz: number | null; mode: string }

const LISTEN: Record<string, Mode> = { FM: 'FM', NFM: 'NFM', AM: 'AM', WFM: 'WFM' };
/** The analog mode Squawk can listen with, or null for DMR and other digital modes. */
export const listenMode = (mode: string): Mode | null => LISTEN[mode.trim().toUpperCase()] ?? null;

export function channelFromRepeater(h: RepeaterRecord, id: string): { channel: Channel; notes: string[] } | null {
  const mode = listenMode(h.mode);
  if (!mode || !(h.outputHz > 0)) return null;
  const notes: string[] = [];
  const name = (h.callsign?.trim() || h.name.trim() || `${(h.outputHz / 1e6).toFixed(4)} MHz`).slice(0, 32);
  const channel: Channel = { id, name, rxMHz: Math.round(h.outputHz) / 1e6, txMHz: null, mode, source: 'import' };
  if (h.outputToneHz != null) {
    if (isStandardTone(h.outputToneHz)) channel.rxSquelch = { type: 'ctcss', hz: h.outputToneHz };
    else notes.push(`its output tone (${h.outputToneHz} Hz) is not a standard CTCSS tone, so no receive tone was set`);
  }
  return { channel, notes };
}
