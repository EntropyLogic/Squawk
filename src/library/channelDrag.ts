/** Dragging channels between the two lists side by side: the channels and the list they came from. */
import type { DragEvent } from 'react';
import type { Channel } from '../domain/types';

export const CHANNEL_DRAG = 'application/x-squawk-channels';
export function startChannelDrag(e: DragEvent, from: string, channels: Channel[]) {
  e.dataTransfer.setData(CHANNEL_DRAG, JSON.stringify({ from, channels }));
  e.dataTransfer.effectAllowed = 'copy';
}
export function readChannelDrag(e: DragEvent): { from: string; channels: Channel[] } | null {
  try {
    const v = JSON.parse(e.dataTransfer.getData(CHANNEL_DRAG)) as { from?: unknown; channels?: unknown };
    return typeof v.from === 'string' && Array.isArray(v.channels) ? { from: v.from, channels: v.channels as Channel[] } : null;
  } catch { return null; }
}
export const isChannelDrag = (e: DragEvent) => e.dataTransfer.types.includes(CHANNEL_DRAG);
