/**
 * "Send to radio": copies of library channels added to a radio profile, ready for the write
 * preview. Pure planning only; nothing here touches a radio. Each copy gets the lowest free
 * memory slot inside the radio's range. A channel is skipped, with a reason, when the radio
 * cannot hold it: a mode it lacks, a frequency outside its bands, no free memory, or a channel
 * that is already there. Transmit frequencies are copied only if the user set one; Squawk
 * never adds one.
 */
import type { Channel, RadioProfile } from './types';

/** The parts of a CHIRP radio's features this needs (null when unknown, e.g. DMR codeplugs). */
export interface SendFeatures { memoryBounds: [number, number]; validModes: string[]; validBands: [number, number][]; validNameLength: number }

export interface SendRow { source: Channel; slot?: number; skip?: string; notes: string[] }

const hz = (mhz: number) => Math.round(mhz * 1e6);

/** CHIRP reports bands in Hz; accept MHz too in case a driver reports it that way. */
function inBands(mhz: number, bands: [number, number][]) {
  if (!bands.length) return true;
  return bands.some(([a, b]) => b > 1e5 ? hz(mhz) >= a && hz(mhz) <= b : mhz >= a && mhz <= b);
}

export function planSend(channels: Channel[], target: RadioProfile, features: SendFeatures | null): SendRow[] {
  const used = new Set(target.channels.map(c => c.slot).filter((s): s is number => typeof s === 'number'));
  const [lo, hi] = features?.memoryBounds ?? [0, Number.MAX_SAFE_INTEGER];
  let cursor = features ? lo : (used.size ? Math.max(...used) + 1 : 0);
  const planned: Channel[] = [];
  return channels.map(ch => {
    const same = (t: Channel) => hz(t.rxMHz) === hz(ch.rxMHz) && t.mode === ch.mode && (t.txMHz === null ? null : hz(t.txMHz)) === (ch.txMHz === null ? null : hz(ch.txMHz));
    const dup = target.channels.find(same) ?? planned.find(same);
    if (dup) return { source: ch, skip: dup.slot !== undefined ? `already on this radio (memory ${dup.slot})` : 'already on this radio', notes: [] };
    if (features && !features.validModes.includes(ch.mode)) return { source: ch, skip: `this radio has no ${ch.mode} mode`, notes: [] };
    if (features && !inBands(ch.rxMHz, features.validBands)) return { source: ch, skip: `${ch.rxMHz.toFixed(4)} MHz is outside this radio's receive range`, notes: [] };
    if (features && ch.txMHz !== null && !inBands(ch.txMHz, features.validBands)) return { source: ch, skip: 'its transmit frequency is outside this radio’s range', notes: [] };
    while (used.has(cursor) && cursor <= hi) cursor++;
    if (cursor > hi) return { source: ch, skip: 'no free memory left on this radio', notes: [] };
    const slot = cursor;
    used.add(slot);
    planned.push(ch);
    const notes: string[] = [];
    if (features && features.validNameLength > 0 && ch.name.length > features.validNameLength) notes.push(`the radio keeps ${features.validNameLength} characters of the name`);
    if (ch.txMHz !== null) notes.push('has a transmit frequency you set; the write preview flags it for review');
    return { source: ch, slot, notes };
  });
}

/** The copy that goes into the radio profile: its own id and slot; no links into the other profile. */
export function copyForRadio(ch: Channel, slot: number, id: string): Channel {
  const out: Channel = { id, name: ch.name, rxMHz: ch.rxMHz, txMHz: ch.txMHz, mode: ch.mode, slot, source: 'manual' };
  if (ch.txSquelch) out.txSquelch = ch.txSquelch;
  if (ch.rxSquelch) out.rxSquelch = ch.rxSquelch;
  if (ch.scanSkip) out.scanSkip = true;
  if (ch.colorCode !== undefined) out.colorCode = ch.colorCode;
  if (ch.timeSlot !== undefined) out.timeSlot = ch.timeSlot;
  return out;
}

export function applySend(target: RadioProfile, rows: SendRow[], newId: () => string): RadioProfile {
  const added = rows.filter(r => r.slot !== undefined).map(r => copyForRadio(r.source, r.slot!, newId()));
  return { ...target, channels: [...target.channels, ...added], revision: target.revision + 1, updatedAt: new Date().toISOString() };
}
