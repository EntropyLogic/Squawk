/**
 * Phase 4 Signal lab: tuning maths, event folding, the LIVE/SIMULATED badge, receive-only
 * channels, bounded audio latency, and static receive-only checks over the UI code.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyEvent, badge, COLORMAP, decodePcm, defaultOffset, IDLE, offsetFromClick, parseMhz, planTune, receiveChannel,
  type SdrEvent, type SdrStatus,
} from '../src/domain/sdr';
import { AudioPlayer } from '../src/services/sdr';

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');
const streaming: SdrStatus = { ...IDLE, state: 'streaming', session: 3, kind: 'hardware', live: true, label: 'RTLSDRBlog Blog V4', rateHz: 2_400_000, centerHz: 98_000_000, mode: 'wfm', offsetHz: 300_000 };

describe('tuning', () => {
  it('parses MHz within the receiver range only', () => {
    expect(parseMhz('98.3')).toBe(98_300_000);
    expect(parseMhz('162,55')).toBe(162_550_000);
    for (const bad of ['', 'abc', '0.05', '5000', 'NaN']) expect(parseMhz(bad)).toBeNull();
  });
  it('listens away from the centre (DC spike) and keeps the centre when the channel fits', () => {
    expect(defaultOffset(2_400_000)).toBe(300_000);
    expect(planTune(98_300_000, 'wfm', null, 2_400_000)).toEqual({ centerHz: 98_000_000, offsetHz: 300_000 });
    expect(planTune(98_700_000, 'wfm', { centerHz: 98_000_000, rateHz: 2_400_000 }, 2_400_000)).toEqual({ centerHz: 98_000_000, offsetHz: 700_000 });
    // Too close to the edge for a 200 kHz broadcast channel: recentre.
    expect(planTune(99_100_000, 'wfm', { centerHz: 98_000_000, rateHz: 2_400_000 }, 2_400_000)).toEqual({ centerHz: 98_800_000, offsetHz: 300_000 });
    // On the DC spike: recentre.
    expect(planTune(98_000_000, 'nfm', { centerHz: 98_000_000, rateHz: 2_400_000 }, 2_400_000).offsetHz).toBe(300_000);
  });
  it('click-to-tune snaps to the mode step and stays inside the span', () => {
    expect(98_000_000 + offsetFromClick(0.5 + 310_000 / 2_400_000, 98_000_000, 2_400_000, 'wfm')).toBe(98_300_000);
    expect(146_400_000 + offsetFromClick(0.5 + 121_100 / 1_920_000, 146_400_000, 1_920_000, 'nfm')).toBe(146_520_000);
    expect(Math.abs(offsetFromClick(1, 98_000_000, 2_400_000, 'wfm'))).toBeLessThanOrEqual(1_100_000);
    expect(Math.abs(offsetFromClick(-3, 98_000_000, 2_400_000, 'am'))).toBeLessThanOrEqual(1_195_000);
  });
});

describe('events and badge', () => {
  it('shows LIVE only when the core says live on a hardware session', () => {
    expect(badge(streaming).label).toBe('LIVE');
    expect(badge({ ...streaming, live: false }).label).toBe('NOT LIVE');
    expect(badge({ ...streaming, kind: 'simulated', live: true }).label).toBe('SIMULATED');
    expect(badge({ ...streaming, state: 'lost', lastError: ['SDR_LOST', 'receiver lost: no samples for 2 seconds'] })).toMatchObject({ label: 'RECEIVER LOST', tone: 'red' });
    expect(badge(IDLE).label).toBe('STOPPED');
  });
  it('folds events, ignores older sessions, and takes LIVE from the event', () => {
    const ev = (e: Record<string, unknown>) => ({ session: 3, live: false, kind: 'hardware', ...e }) as SdrEvent;
    let s = applyEvent(streaming, ev({ event: 'stats', samplesPerSec: 1e6, expectedPerSec: 2.4e6, totalSamples: 4e6, overflows: 0, droppedBuffers: 0, timeouts: 4, cpuPct: 2, frameMs: 0.3, queue: 0, pilotDb: null, levelDbfs: -30 }));
    expect(s.live).toBe(false);
    expect(s.stats?.timeouts).toBe(4);
    expect(applyEvent(s, { ...ev({ event: 'error', code: 'SDR_PROTOCOL', message: 'x' }), session: 2 })).toBe(s);
    expect(applyEvent(s, ev({ event: 'error', code: 'SDR_RECORDING', message: 'disk full' })).state).toBe('streaming');
    expect(applyEvent(s, ev({ event: 'error', code: 'SDR_WORKER_EXITED', message: 'gone' })).state).toBe('error');
    s = applyEvent(s, { ...ev({ event: 'status', state: 'streaming', kind: 'simulated', label: 'Simulated receiver', rateHz: 960_000, centerHz: 146e6, gainDb: null, gainRange: null, mode: 'nfm', offsetHz: 120_000 }), session: 4, kind: 'simulated' });
    expect(s).toMatchObject({ session: 4, kind: 'simulated', stats: null, rateHz: 960_000 });
  });
});

describe('receive-only channels', () => {
  it('never carry a transmit frequency', () => {
    expect(receiveChannel(162_550_000, 'nfm', 'a')).toEqual({ id: 'a', name: 'SDR 162.5500', rxMHz: 162.55, txMHz: null, mode: 'NFM', source: 'manual' });
    expect(receiveChannel(98_300_000, 'wfm', 'b')?.mode).toBe('WFM');
    expect(receiveChannel(119_100_000, 'am', 'c')?.txMHz).toBeNull();
    expect(receiveChannel(98_300_000, 'off', 'd')).toBeNull();
  });
});

describe('audio', () => {
  it('decodes 16-bit little-endian PCM', () => {
    const pcm = btoa(String.fromCharCode(0x00, 0x40, 0x00, 0xc0, 0xff, 0x7f));
    expect(Array.from(decodePcm(pcm))).toEqual([0.5, -0.5, 32767 / 32768]);
  });
  it('bounds playback latency by dropping chunks instead of queueing them', async () => {
    const starts: number[] = [];
    class FakeContext {
      currentTime = 0; state = 'running'; destination = {};
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      createBuffer() { return { copyToChannel() {} }; }
      createBufferSource() { return { buffer: null, connect() {}, start(t: number) { starts.push(t); } }; }
      async resume() {} async close() {}
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeContext;
    const p = new AudioPlayer(0.12, 0.6);
    await p.resume();
    for (let i = 0; i < 30; i++) p.play(new Float32Array(1920), 48_000); // 30 × 40 ms arriving at once
    expect(starts[0]).toBeCloseTo(0.12);
    expect(starts.length).toBe(13);
    expect(p.dropped).toBe(17);
  });
  it('has a full colour map', () => { expect(COLORMAP.length).toBe(768); });
});

describe('static receive-only checks', () => {
  const page = read('src', 'sdr', 'SignalLab.tsx');
  const client = read('src', 'services', 'sdr.ts');
  const domain = read('src', 'domain', 'sdr.ts');
  it('the Signal lab never sets LIVE itself or reaches radio writes, programs or the network', () => {
    for (const src of [page, client, domain]) {
      expect(src).not.toMatch(/\blive\s*[:=]\s*true/);
      expect(src).not.toMatch(/write_preview|write_approve|write_execute|read_radio|chirp_|dmr_|agent_|sources_refresh/);
      expect(src).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|https?:\/\/[A-Za-z0-9]/);
      expect(src).not.toMatch(/\b(set_?bias\w*|bias_?tee|biastee|eeprom\w*)\s*[:=(]|transmit\(|txMHz:\s*(?!\s|null)/i);
    }
  });
  it('the client calls only sdr_* commands', () => {
    const calls = [...client.matchAll(/invoke<[^>]*>\('([a-z_]+)'/g)].map(m => m[1]);
    expect(calls.length).toBe(11);
    for (const c of calls) expect(c).toMatch(/^sdr_/);
  });
  it('a connected receiver is the default; the simulator is chosen on purpose and says so', () => {
    expect(page).toMatch(/client\.discover\(\)\.then\(d => \{[\s\S]*?setSource\(cur => cur === 'sim' \? `device:\$\{d\.devices\[0\]\.index\}` : cur\)/);
    expect(page).toContain("'Start simulator'");
    expect(page).toContain('Simulated receiver (test signals, not real)');
  });
  it('a simulated session is labelled on the display itself', () => {
    expect(page).toContain('SIMULATED SIGNALS · NOT RECEIVED');
    expect(domain).toContain("label: 'SIMULATED'");
  });
});
