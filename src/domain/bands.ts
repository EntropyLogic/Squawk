/**
 * Amateur bands (US band edges) and the transmit default for new channels (ADR-008).
 *
 * New channels on amateur frequencies transmit as well as receive: simplex (the same
 * frequency) by default, or a repeater's input when it comes from a repeater list. The
 * operator is responsible for transmitting only where their licence allows; Settings can turn
 * the default off. Non-amateur frequencies (weather, marine, aviation, broadcast, FRS/GMRS…)
 * are always receive-only. Other regions' band plans differ; these are the US edges.
 */
import type { Channel } from './types';

export const AMATEUR_BANDS: readonly { name: string; lo: number; hi: number }[] = [
  { name: '10m', lo: 28, hi: 29.7 }, { name: '6m', lo: 50, hi: 54 }, { name: '2m', lo: 144, hi: 148 }, { name: '1.25m', lo: 222, hi: 225 },
  { name: '70cm', lo: 420, hi: 450 }, { name: '33cm', lo: 902, hi: 928 }, { name: '23cm', lo: 1240, hi: 1300 },
];
export const isAmateur = (mhz: number | null | undefined) => mhz != null && AMATEUR_BANDS.some(b => mhz >= b.lo && mhz <= b.hi);

/** The transmit frequency a new channel gets: simplex on an amateur frequency when enabled, else none. */
export const simplexTx = (rxMHz: number, enabled: boolean): number | null => enabled && isAmateur(rxMHz) ? rxMHz : null;

const hz = (mhz: number) => Math.round(mhz * 1e6);
/**
 * The receive frequency changed. A simplex channel stays simplex (if the new frequency is
 * amateur; otherwise it becomes receive-only). Any other transmit setting is left alone.
 */
export function withReceive(c: Channel, rxMHz: number): Partial<Channel> {
  const simplex = c.txMHz !== null && hz(c.txMHz) === hz(c.rxMHz);
  return simplex ? { rxMHz, txMHz: simplexTx(rxMHz, true) } : { rxMHz };
}
