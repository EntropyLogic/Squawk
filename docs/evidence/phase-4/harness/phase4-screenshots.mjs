// Phase 4 UI evidence. The Signal lab is rendered in Chrome with a MOCKED Tauri IPC that
// replays event streams recorded from the real Squawk worker process (real executable,
// real core validation). Every mocked screenshot carries a visible label saying so.
// Usage: node phase4.mjs <repo> <outdir> <capture.jsonl> <name> [discovery.json] [--redact]
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';

const [repo, out, capturePath, name, discoveryPath, ...flags] = process.argv.slice(2);
const redact = flags.includes('--redact');
mkdirSync(out, { recursive: true });
const recorded = capturePath === '-' ? [] : readFileSync(capturePath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
// A "streaming" picture shows the session before the user pressed Stop: replay up to the last frame.
const lastFrame = recorded.map(e => e.event).lastIndexOf('spectrum');
const capture = flags.includes('--to-end') ? recorded : recorded.slice(0, lastFrame + 1);
const discovery = discoveryPath && discoveryPath !== '-' ? JSON.parse(readFileSync(discoveryPath, 'utf8')) : { soapy: true, devices: [], error: null };
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });

async function page(mocked, label) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1180 } });
  const p = await ctx.newPage();
  const requests = [];
  p.on('request', r => requests.push(r.url()));
  if (mocked) {
    await p.addInitScript(({ capture, discovery, label }) => {
      const calls = [];
      window.__SQUAWK_MOCK_CALLS__ = calls;
      const callbacks = {};
      let nextCb = 1, listener = null, presets = [];
      const session = capture.find(e => e.session)?.session ?? 1;
      const kind = capture.find(e => e.kind)?.kind ?? 'simulated';
      const replay = () => {
        let t = 0;
        for (const e of capture) {
          t += e.event === 'spectrum' ? 50 : 5;
          setTimeout(() => listener && callbacks[listener]?.({ event: 'sdr-event', id: 1, payload: e }), t);
        }
      };
      const respond = async (cmd, args) => {
        calls.push(cmd);
        switch (cmd) {
          case 'native_status': return { app: 'Squawk', version: '0.1.0', hardwareWritesEnabled: false, driverBackendsConnected: false, storage: 'sqlite', message: 'mock' };
          case 'storage_status': return { backend: 'sqlite', schemaVersion: 5, profiles: 1, revisions: 0, backups: 0, audit: { entries: 1, intact: true } };
          case 'profile_load': return null;
          case 'profile_save': return { profileId: args.profile.id, headRevision: args.profile.revision, created: true };
          case 'profile_revisions': case 'profiles_list': case 'sources_list': return [];
          case 'agent_status': return { running: false, version: null, versionSupported: false, port: 11434, models: [], error: 'not running' };
          case 'sdr_status': return { state: 'idle', session: 0, kind: null, live: false, label: null, rateHz: null, centerHz: null, gainDb: null, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };
          case 'sdr_discover': await new Promise(r => setTimeout(r, 120)); return discovery;
          case 'sdr_start': setTimeout(replay, 30); return { state: 'starting', session, kind, live: false, label: null, rateHz: args.rateHz, centerHz: args.centerHz, gainDb: args.gainDb, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };
          case 'sdr_demod': case 'sdr_tune': case 'sdr_gain': return null;
          case 'sdr_record': return args.on ? 'squawk-recording.wav' : null;
          case 'sdr_stop': return { state: 'stopped', session, kind, live: false, label: null, rateHz: null, centerHz: null, gainDb: null, gainRange: null, mode: 'off', offsetHz: 0, stats: null, recording: null, lastError: null };
          case 'sdr_presets_list': return presets;
          case 'sdr_preset_save': { const p = { ...args.preset, id: `sp-${presets.length + 1}`, createdAt: '2026-11-22T00:00:00Z' }; presets = [...presets, p]; return p; }
          case 'sdr_preset_delete': presets = presets.filter(p => p.id !== args.id); return null;
          case 'plugin:event|listen': listener = args.handler; return 1;
          case 'plugin:event|unlisten': return null;
          default: throw { code: 'MOCK', message: `not mocked: ${cmd}` };
        }
      };
      window.__TAURI_INTERNALS__ = {
        invoke: respond,
        transformCallback: (cb) => { const id = nextCb++; callbacks[id] = cb; return id; },
        unregisterCallback: (id) => { delete callbacks[id]; },
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      // Headless Chrome has no audio device: a silent stand-in (audio is not part of this evidence).
      window.AudioContext = class { constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
        createGain() { return { gain: { value: 1 }, connect() {} }; } createBuffer() { return { copyToChannel() {} }; }
        createBufferSource() { return { connect() {}, start() {} }; } async resume() {} async close() {} };
      window.addEventListener('DOMContentLoaded', () => {
        const tag = document.createElement('div');
        tag.textContent = label;
        tag.style.cssText = 'position:fixed;left:300px;top:8px;z-index:9999;background:#7c2d12;color:#fff;font:600 11px system-ui;padding:6px 10px;border-radius:6px;opacity:.92;max-width:760px';
        document.body.appendChild(tag);
      });
    }, { capture, discovery, label });
  }
  await p.goto('http://127.0.0.1:1420/', { waitUntil: 'load' });
  await p.waitForTimeout(500);
  return { p, ctx, requests };
}
const nav = (p) => p.getByRole('button', { name: /^Signal lab/ }).first().click();
const hideFrequencies = (p) => p.addStyleTag({ content: '[data-private]{filter:blur(16px)!important;opacity:.5} .notice{display:none!important}' });

if (name === 'browser') {
  const { p, ctx, requests } = await page(false);
  await nav(p); await p.waitForTimeout(250);
  await p.screenshot({ path: `${out}/p4-01-browser-preview.png`, fullPage: true });
  console.log('browser requests outside the dev server:', requests.filter(u => !u.startsWith('http://127.0.0.1:1420/')).length);
  await ctx.close();
} else {
  const kind = capture.find(e => e.kind)?.kind ?? 'simulated';
  const label = name === 'idle' ? 'EVIDENCE RENDER · native IPC mocked; receiver list recorded from the real Squawk worker with the RTL-SDR attached; receiver not started' : `EVIDENCE RENDER · native IPC mocked; Signal lab events replayed from a ${kind === 'hardware' ? 'REAL RTL-SDR session' : 'simulated-receiver session'} recorded through the real Squawk worker process${redact ? ' · frequencies hidden (location privacy)' : ''}`;
  const { p, ctx } = await page(true, label);
  await nav(p); await p.waitForTimeout(250);
  if (redact) await hideFrequencies(p);
  if (name === 'idle') {
    await p.getByRole('button', { name: /Find receivers/ }).click(); await p.waitForTimeout(400);
    await p.screenshot({ path: `${out}/p4-02-signal-lab-ready.png`, fullPage: true });
  } else {
    const listen = flags.find(f => f.startsWith('--listen='))?.slice(9);
    if (listen) await p.getByLabel('Listening frequency (MHz)').fill(listen);
    if (kind === 'hardware') { await p.getByRole('button', { name: /Find receivers/ }).click(); await p.waitForTimeout(300); }
    await p.getByRole('button', { name: /Start (receiver|simulator)/ }).click();
    const frames = capture.filter(e => e.event === 'spectrum').length;
    await p.waitForTimeout(Math.min(9000, frames * 50 + 600));
    if (redact) await hideFrequencies(p);
    if (name === 'presets') {
      await p.getByLabel('Preset name').fill('Demo station');
      await p.getByRole('button', { name: /Save preset/ }).click(); await p.waitForTimeout(150);
      await p.getByRole('button', { name: /Save as receive-only channel/ }).click(); await p.waitForTimeout(250);
    }
    await p.screenshot({ path: `${out}/${name}.png`, fullPage: true });
    const badge = await p.getByTestId('sdr-badge').textContent();
    if (name === 'presets') { await p.getByRole('button', { name: /^Channel library/ }).first().click(); await p.waitForTimeout(300); await p.screenshot({ path: `${out}/${name}-library.png`, fullPage: true }); }
    console.log(name, 'badge:', badge, 'calls:', (await p.evaluate(() => window.__SQUAWK_MOCK_CALLS__)).filter(c => c.startsWith('sdr_')).join(','));
  }
  await ctx.close();
}
await browser.close();
