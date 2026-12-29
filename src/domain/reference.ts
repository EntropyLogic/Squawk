/**
 * Simplex calling frequencies (ARRL band plan, United States): fixed, published, and useful to
 * listen to anywhere. Transmitting on them needs an amateur licence. With `transmit` (the
 * amateur default, ADR-008) they are simplex channels; otherwise receive-only. The same list is in the core's reference list,
 * `src-tauri/src/agent/reference.rs`; tests/reference.test.ts keeps the two identical.
 */
import type { Channel } from './types';

export type CallingBand = '2m' | '70cm' | '1.25m' | '6m';
export interface CallingChannel { band: CallingBand; name: string; mhz: number }
export const CALLING: readonly CallingChannel[] = [
  { band: '2m', name: '2m Call 146.520', mhz: 146.52 }, { band: '70cm', name: '70cm Call 446.000', mhz: 446 },
  { band: '1.25m', name: '1.25m Call 223.500', mhz: 223.5 }, { band: '6m', name: '6m Call 52.525', mhz: 52.525 },
];
export const callingChannel = (c: CallingChannel, id: string, transmit = false): Channel => ({ id, name: c.name, rxMHz: c.mhz, txMHz: transmit ? c.mhz : null, mode: 'FM', source: 'manual' });
