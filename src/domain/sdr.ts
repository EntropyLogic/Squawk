/**
 * Signal lab helpers (Phase 4): pure functions shared by the UI and its tests.
 * Receive only: nothing here produces a transmit frequency.
 */
import type { Channel, Mode as ChannelMode } from './types';

export const RATES = [960_000, 1_200_000, 1_920_000, 2_400_000] as const;
export type DemodMode = 'off' | 'wfm' | 'nfm' | 'am';
export const DEMOD_LABEL: Record<DemodMode, string> = { off: 'Off (spectrum only)', wfm: 'Broadcast FM (WFM)', nfm: 'Narrow FM (NFM)', am: 'AM' };
/** Half-width of the audio channel each demodulator listens to, in Hz. */
export const CHANNEL_HALF_WIDTH: Record<DemodMode, number> = { off: 0, wfm: 100_000, nfm: 12_500, am: 5_000 };
/** Click-to-tune snaps the listening frequency to these steps. */
export const SNAP_HZ: Record<DemodMode, number> = { off: 1_000, wfm: 100_000, nfm: 2_500, am: 5_000 };
export const MIN_HZ = 100_000;
export const MAX_HZ = 2_200_000_000;

export interface SdrStatus {
  state: 'idle' | 'starting' | 'streaming' | 'stopping' | 'stopped' | 'lost' | 'error';
  session: number; kind: 'hardware' | 'simulated' | null; live: boolean; label: string | null;
  rateHz: number | null; centerHz: number | null; gainDb: number | null; gainRange: [number, number] | null;
  mode: DemodMode; offsetHz: number; stats: SdrStats | null; recording: SdrRecording | null; lastError: [string, string] | null;
}
export interface SdrStats {
  samplesPerSec: number; expectedPerSec: number; totalSamples: number; overflows: number; droppedBuffers: number; timeouts: number;
  cpuPct: number; frameMs: number; queue: number; pilotDb: number | null; levelDbfs: number;
}
export interface SdrRecording { state: 'recording' | 'saved'; path: string; seconds: number; bytes: number; reason: string | null }
export interface SdrDevice { index: number; driver: string; label: string; manufacturer: string | null; product: string | null; tuner: string | null }
export interface Discovery { soapy: boolean; devices: SdrDevice[]; error: string | null }
export interface Preset { id: string; name: string; listenHz: number; mode: Exclude<DemodMode, 'off'>; rateHz: number; gainDb: number | null; createdAt: string }

/** Events the core forwards from the receiver worker (already validated by the core). */
export type SdrEvent = { session: number; live: boolean; kind: 'hardware' | 'simulated' } & (
  | { event: 'status'; state: string; kind: string; label: string; rateHz: number; centerHz: number; gainDb: number | null; gainRange: [number, number] | null; mode: DemodMode; offsetHz: number }
  | { event: 'spectrum'; seq: number; centerHz: number; rateHz: number; minDb: number; rangeDb: number; bins: string }
  | { event: 'audio'; seq: number; rate: number; pcm: string; levelDbfs: number }
  | ({ event: 'stats' } & SdrStats)
  | ({ event: 'recording' } & SdrRecording)
  | { event: 'error'; code: string; message: string }
);

export const mhz = (hz: number, digits = 4) => (hz / 1e6).toFixed(digits);
export const parseMhz = (text: string): number | null => {
  const v = Number(text.trim().replace(',', '.'));
  if (!Number.isFinite(v) || text.trim() === '') return null;
  const hz = Math.round(v * 1e6);
  return hz >= MIN_HZ && hz <= MAX_HZ ? hz : null;
};

/** Listening away from the centre avoids the receiver's DC spike. */
export const defaultOffset = (rateHz: number) => rateHz / 8;

/**
 * Where to put the centre and the demodulator for a listening frequency. Keeps the current
 * centre when the whole channel already fits inside the displayed span.
 */
export function planTune(listenHz: number, mode: DemodMode, current: { centerHz: number; rateHz: number } | null, rateHz: number): { centerHz: number; offsetHz: number } {
  if (current && current.rateHz === rateHz) {
    const off = listenHz - current.centerHz;
    const limit = rateHz / 2 - CHANNEL_HALF_WIDTH[mode] - rateHz * 0.04;
    if (Math.abs(off) <= limit && Math.abs(off) >= CHANNEL_HALF_WIDTH[mode] / 2 + 10_000) return { centerHz: current.centerHz, offsetHz: off };
  }
  const offsetHz = defaultOffset(rateHz);
  return { centerHz: listenHz - offsetHz, offsetHz };
}

/** Click-to-tune: a horizontal position (0..1) on the spectrum to a snapped offset. */
export function offsetFromClick(fraction: number, centerHz: number, rateHz: number, mode: DemodMode): number {
  const f = Math.min(1, Math.max(0, fraction));
  const raw = centerHz + (f - 0.5) * rateHz;
  const step = SNAP_HZ[mode];
  const snapped = Math.round(raw / step) * step;
  const limit = rateHz / 2 - CHANNEL_HALF_WIDTH[mode];
  return Math.max(-limit, Math.min(limit, snapped - centerHz));
}

export function decodeBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
/** 16-bit little-endian PCM to floats in −1..1. */
export function decodePcm(b64: string): Float32Array {
  const bytes = decodeBase64(b64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(bytes.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

/** Waterfall colours: dark blue → teal → yellow → white (256 entries). */
export const COLORMAP: Uint8ClampedArray = (() => {
  const stops: [number, number, number, number][] = [[0, 7, 21, 34], [0.35, 0, 90, 140], [0.6, 0, 201, 200], [0.82, 251, 191, 36], [1, 255, 255, 240]];
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const k = stops.findIndex(s => s[0] >= t);
    const [a, b] = k <= 0 ? [stops[0], stops[0]] : [stops[k - 1], stops[k]];
    const u = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * u;
  }
  return lut;
})();

/** The badge shown above the spectrum. Only the core's `live` flag can produce LIVE. */
export function badge(s: SdrStatus | null): { label: string; tone: 'green' | 'amber' | 'red' | 'muted'; detail: string } {
  if (!s || s.state === 'idle') return { label: 'STOPPED', tone: 'muted', detail: 'The receiver is not running.' };
  if (s.state === 'lost') return { label: 'RECEIVER LOST', tone: 'red', detail: s.lastError?.[1] ?? 'The receiver stopped delivering samples.' };
  if (s.state === 'error') return { label: 'ERROR', tone: 'red', detail: s.lastError?.[1] ?? 'The receiver stopped.' };
  if (s.state === 'stopped' || s.state === 'stopping') return { label: 'STOPPED', tone: 'muted', detail: 'The receiver is not running.' };
  if (s.kind === 'simulated') return { label: 'SIMULATED', tone: 'amber', detail: 'Synthetic signals generated by Squawk. Nothing is being received.' };
  if (s.live) return { label: 'LIVE', tone: 'green', detail: `Receiving from ${s.label ?? 'the receiver'}.` };
  if (s.state === 'starting') return { label: 'STARTING', tone: 'muted', detail: 'Opening the receiver…' };
  return { label: 'NOT LIVE', tone: 'amber', detail: 'Samples are not arriving at the requested rate; the display may be stale.' };
}

const CHANNEL_MODE: Record<Exclude<DemodMode, 'off'>, ChannelMode> = { wfm: 'WFM', nfm: 'NFM', am: 'AM' };

/** A receive-only channel for the listening frequency (no transmit frequency, ever). */
export function receiveChannel(listenHz: number, mode: DemodMode, id: string): Channel | null {
  if (mode === 'off' || listenHz < MIN_HZ || listenHz > MAX_HZ) return null;
  const rxMHz = Math.round(listenHz / 100) / 1e4; // 100 Hz resolution
  return { id, name: `SDR ${rxMHz.toFixed(4)}`, rxMHz, txMHz: null, mode: CHANNEL_MODE[mode], source: 'manual' };
}

export const ratePct = (s: SdrStats | null) => !s || s.expectedPerSec <= 0 ? null : Math.round(100 * s.samplesPerSec / s.expectedPerSec);
export const PILOT_THRESHOLD_DB = 15;

export const IDLE: SdrStatus = { state: 'idle', session: 0, kind: null, live: false, label: null, rateHz: null, centerHz: null, gainDb: null, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };

/** Errors the core raises itself when it stops a session (no status event follows). */
const CORE_FATAL = ['SDR_PROTOCOL', 'SDR_DEVICE_CHANGED', 'SDR_WORKER_EXITED'];

/** Folds one core event into the displayed status. Events from older sessions are ignored. */
export function applyEvent(s: SdrStatus, e: SdrEvent): SdrStatus {
  if (e.session < s.session) return s;
  const base: SdrStatus = e.session > s.session ? { ...IDLE, session: e.session, kind: e.kind, state: 'starting' } : s;
  const next: SdrStatus = { ...base, live: e.live, kind: e.kind };
  switch (e.event) {
    case 'status': return { ...next, state: e.state as SdrStatus['state'], label: e.label, rateHz: e.rateHz, centerHz: e.centerHz, gainDb: e.gainDb, gainRange: e.gainRange, mode: e.mode, offsetHz: e.offsetHz };
    case 'stats': { const { event: _e, session: _s, live: _l, kind: _k, ...stats } = e; return { ...next, stats }; }
    case 'recording': { const { event: _e, session: _s, live: _l, kind: _k, ...rec } = e; return { ...next, recording: rec }; }
    case 'error': return { ...next, lastError: [e.code, e.message], state: e.code === 'SDR_LOST' ? 'lost' : CORE_FATAL.includes(e.code) ? 'error' : next.state };
    default: return next;
  }
}
