/**
 * Moving channels between channel lists (side by side in the Channel library). A copy gets
 * its own id and keeps only the channel's own settings: no memory slot (that belongs to a
 * radio) and no links to contacts, group lists or radio IDs in the other list. A transmit
 * frequency is kept only if the user set one; nothing is inferred. Channels already in the
 * target (same receive, transmit and mode) are not copied twice.
 */
import type { Channel, RadioProfile } from './types';

const hz = (mhz: number | null) => mhz === null ? null : Math.round(mhz * 1e6);
export const sameChannel = (a: Channel, b: Channel) => hz(a.rxMHz) === hz(b.rxMHz) && hz(a.txMHz) === hz(b.txMHz) && a.mode === b.mode;

export function copyForList(ch: Channel, id: string): Channel {
  const out: Channel = { id, name: ch.name, rxMHz: ch.rxMHz, txMHz: ch.txMHz, mode: ch.mode, source: ch.source === 'agent-draft' ? 'manual' : ch.source };
  if (ch.txSquelch) out.txSquelch = ch.txSquelch;
  if (ch.rxSquelch) out.rxSquelch = ch.rxSquelch;
  if (ch.scanSkip) out.scanSkip = true;
  if (ch.colorCode !== undefined) out.colorCode = ch.colorCode;
  if (ch.timeSlot !== undefined) out.timeSlot = ch.timeSlot;
  if (ch.admit !== undefined) out.admit = ch.admit;
  return out;
}

/** The target with copies appended (a new revision only if anything was copied). */
export function copyIntoList(target: RadioProfile, channels: Channel[], newId: () => string): { next: RadioProfile; copied: Channel[]; already: number } {
  const copied: Channel[] = [];
  let already = 0;
  for (const ch of channels) {
    if (target.channels.some(t => sameChannel(t, ch)) || copied.some(t => sameChannel(t, ch))) { already++; continue; }
    copied.push(copyForList(ch, newId()));
  }
  const next = copied.length ? { ...target, channels: [...target.channels, ...copied], revision: target.revision + 1, updatedAt: new Date().toISOString() } : target;
  return { next, copied, already };
}

/** Removes channels and every zone reference to them (a zone pointing at a missing channel is invalid). */
export function removeChannels(p: RadioProfile, ids: readonly string[]): Pick<RadioProfile, 'channels' | 'zones'> {
  const gone = new Set(ids);
  return {
    channels: p.channels.filter(c => !gone.has(c.id)),
    zones: p.zones.map(z => ({ ...z, channelIds: z.channelIds.filter(id => !gone.has(id)), ...(z.channelIdsB ? { channelIdsB: z.channelIdsB.filter(id => !gone.has(id)) } : {}) })),
  };
}
