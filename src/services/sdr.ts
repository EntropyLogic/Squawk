/**
 * Signal lab client (Phase 4, ADR-004). Native app only. Every call is receive-only: the
 * core runs the receiver in a separate worker process and forwards validated events.
 */
import type { Invoke } from './repository';
import type { DemodMode, Discovery, Preset, SdrEvent, SdrStatus } from '../domain/sdr';

export type Listen = (handler: (e: SdrEvent) => void) => Promise<() => void>;

/** Subscribes to the core's `sdr-event` stream (Tauri event API, core:default permission). */
export async function tauriListen(): Promise<Listen> {
  const { listen } = await import('@tauri-apps/api/event');
  return async handler => listen<SdrEvent>('sdr-event', e => handler(e.payload));
}

export interface StartRequest { source: 'device' | 'sim'; index: number | null; rateHz: number; centerHz: number; gainDb: number | null; ppm: number }

export class SdrClient {
  constructor(private readonly invoke: Invoke, readonly listen: Listen) {}
  status() { return this.invoke<SdrStatus>('sdr_status'); }
  discover() { return this.invoke<Discovery>('sdr_discover'); }
  start(r: StartRequest) { return this.invoke<SdrStatus>('sdr_start', { ...r, index: r.source === 'device' ? r.index : null }); }
  tune(centerHz: number) { return this.invoke<void>('sdr_tune', { centerHz }); }
  gain(gainDb: number | null) { return this.invoke<void>('sdr_gain', { gainDb }); }
  demod(mode: DemodMode, offsetHz: number, deemphasisUs: 50 | 75) { return this.invoke<void>('sdr_demod', { mode, offsetHz, deemphasisUs }); }
  record(on: boolean) { return this.invoke<string | null>('sdr_record', { on }); }
  stop() { return this.invoke<SdrStatus>('sdr_stop'); }
  presets() { return this.invoke<Preset[]>('sdr_presets_list'); }
  savePreset(preset: Omit<Preset, 'id' | 'createdAt'>) { return this.invoke<Preset>('sdr_preset_save', { preset }); }
  deletePreset(id: string) { return this.invoke<void>('sdr_preset_delete', { id }); }
}

/**
 * Plays 48 kHz audio chunks with a small jitter buffer. Latency is bounded: if more than
 * `maxAheadS` is queued (the UI fell behind), chunks are dropped rather than queued.
 */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private next = 0;
  dropped = 0;
  constructor(private readonly leadS = 0.12, private readonly maxAheadS = 0.6) {}
  /** Must be called from a user gesture (browser autoplay rules). */
  async resume() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48_000 });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }
  setVolume(v: number) { if (this.gain) this.gain.gain.value = Math.max(0, Math.min(1, v)); }
  play(samples: Float32Array, rate: number) {
    const ctx = this.ctx;
    if (!ctx || !this.gain || samples.length === 0) return;
    const now = ctx.currentTime;
    // Underrun (or first chunk): start again a little ahead to absorb jitter.
    if (this.next < now + 0.005) this.next = now + this.leadS;
    if (this.next - now > this.maxAheadS) { this.dropped++; return; }
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    src.start(this.next);
    this.next += samples.length / rate;
  }
  async close() { const c = this.ctx; this.ctx = null; this.gain = null; this.next = 0; if (c) await c.close().catch(() => undefined); }
}
