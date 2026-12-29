/**
 * Will a channel fit on a radio model? The limits come from the model's CHIRP driver
 * (`chirp_capabilities` features), so this works before the radio is ever connected. Used by
 * "Send to radio" (which skips what does not fit) and by lists made for a model (which flag it).
 */
import type { Channel } from './types';

/** The parts of a CHIRP radio's features this needs (null when unknown, e.g. DMR codeplugs). */
export interface SendFeatures { memoryBounds: [number, number]; validModes: string[]; validBands: [number, number][]; validNameLength: number }

const hz = (mhz: number) => Math.round(mhz * 1e6);

/** CHIRP reports bands in Hz; accept MHz too in case a driver reports it that way. */
export function inBands(mhz: number, bands: [number, number][]) {
  if (!bands.length) return true;
  return bands.some(([a, b]) => b > 1e5 ? hz(mhz) >= a && hz(mhz) <= b : mhz >= a && mhz <= b);
}

/** Why the radio cannot hold this channel, or null if it can. */
export function fitProblem(ch: Channel, f: SendFeatures): string | null {
  if (f.validModes.length && !f.validModes.includes(ch.mode)) return `this radio has no ${ch.mode} mode`;
  if (!inBands(ch.rxMHz, f.validBands)) return `${ch.rxMHz.toFixed(4)} MHz is outside this radio's receive range`;
  if (ch.txMHz !== null && !inBands(ch.txMHz, f.validBands)) return 'its transmit frequency is outside this radio’s range';
  return null;
}

/** Notes that do not stop the channel fitting (the radio shortens long names). */
export function fitNotes(ch: Channel, f: SendFeatures): string[] {
  return f.validNameLength > 0 && ch.name.length > f.validNameLength ? [`the radio keeps ${f.validNameLength} characters of the name`] : [];
}

export const capacity = (f: SendFeatures) => Math.max(0, f.memoryBounds[1] - f.memoryBounds[0] + 1);

export interface FitReport { capacity: number; used: number; problems: Map<string, string>; shortened: number }
/** A whole list against a model: memories used of the radio's total, and what will not fit. */
export function fitReport(channels: Channel[], f: SendFeatures): FitReport {
  const problems = new Map<string, string>();
  let shortened = 0;
  for (const c of channels) {
    const p = fitProblem(c, f);
    if (p) problems.set(c.id, p);
    else if (fitNotes(c, f).length) shortened++;
  }
  const cap = capacity(f);
  // Channels past the radio's memory count do not fit either (in list order).
  let room = cap;
  for (const c of channels) { if (problems.has(c.id)) continue; if (room > 0) room--; else problems.set(c.id, 'no memory left: the radio holds ' + cap + ' channels'); }
  return { capacity: cap, used: channels.length - problems.size, problems, shortened };
}
