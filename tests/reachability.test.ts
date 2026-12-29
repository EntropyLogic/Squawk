/**
 * Phase 0 gate: "No hardware write / firmware / transmit command is reachable",
 * no hidden network calls, minimal native permissions, approved brand intact.
 * These are static checks over the source tree; runtime checks live in the
 * Rust tests (policy, protocol Method enum, command allowlist).
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NATIVE_COMMANDS } from '../src/services/repository';
import { ADAPTER_ERROR_CODES, normalizeError } from '../src/domain/adapterErrors';

const root = process.cwd();
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');
function walk(dir: string, exts: string[]): string[] {
  return readdirSync(join(root, dir)).flatMap(name => {
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) return walk(rel, exts);
    return exts.some(e => name.endsWith(e)) ? [rel] : [];
  });
}
const HARDWARE_WORDS = ['write', 'read_radio', 'flash', 'transmit', 'upload', 'shell', 'exec', 'spawn', 'serial', 'usb', 'firmware', 'worker'];
const NEVER_ALLOWED = ['flash', 'transmit', 'upload', 'shell', 'spawn', 'firmware'];

describe('native command surface', () => {
  const lib = read('src-tauri', 'src', 'lib.rs');
  const handler = lib.slice(lib.indexOf('generate_handler![') + 'generate_handler!['.length);
  const registered = handler.slice(0, handler.indexOf(']')).split(',').map(s => s.trim()).filter(Boolean);

  const justifiedBlock = lib.slice(lib.indexOf('pub const HARDWARE_ADJACENT'), lib.indexOf('];', lib.indexOf('pub const HARDWARE_ADJACENT')));
  const justified = [...justifiedBlock.matchAll(/\("([a-z_]+)",/g)].map(m => m[1]);

  it('registers exactly the commands the UI knows about', () => {
    expect([...registered].sort()).toEqual([...NATIVE_COMMANDS].sort());
  });
  it('every hardware-adjacent command is explicitly justified, and none can flash, transmit, upload or run programs', () => {
    expect(justified.sort()).toEqual(['chirp_read_radio', 'dmr_read_radio', 'write_approve', 'write_execute', 'write_preview']);
    for (const c of registered) {
      if (HARDWARE_WORDS.some(w => c.includes(w))) expect(justified, c).toContain(c);
      for (const bad of NEVER_ALLOWED) expect(c).not.toContain(bad);
    }
  });
  it('UI invokes only allowlisted commands', () => {
    const literals = walk('src', ['.ts', '.tsx']).flatMap(f => [...read(f).matchAll(/invoke(?:<[^>]*>)?\(\s*['"]([a-z_]+)['"]/g)].map(m => m[1]));
    expect(literals.length).toBeGreaterThan(0);
    for (const name of literals) expect(NATIVE_COMMANDS as readonly string[]).toContain(name);
  });
  it('grants only core:default permissions and no plugins', () => {
    expect(readdirSync(join(root, 'src-tauri', 'capabilities'))).toEqual(['default.json']);
    expect(JSON.parse(read('src-tauri', 'capabilities', 'default.json')).permissions).toEqual(['core:default']);
    const conf = JSON.parse(read('src-tauri', 'tauri.conf.json'));
    expect(conf.plugins ?? {}).toEqual({});
    expect(conf.app.security.csp).not.toMatch(/unsafe-eval|https?:\/\/(?!ipc\.localhost)/);
  });
  it('does not depend on shell, filesystem, HTTP, serial or USB crates/plugins', () => {
    const cargo = read('src-tauri', 'Cargo.toml');
    for (const crate of ['tauri-plugin-shell', 'tauri-plugin-fs', 'tauri-plugin-http', 'serialport', 'tokio-serial', 'rusb', 'hidapi', 'libusb', 'reqwest', 'nusb']) expect(cargo).not.toContain(crate);
    const pkg = JSON.parse(read('package.json'));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    for (const d of deps) expect(d).not.toMatch(/plugin-shell|plugin-fs|plugin-http|serialport|axios|node-fetch|usb/);
  });
  it('keeps writes, receiver and browser-mode hardware controls disabled and labelled', () => {
    const app = read('src', 'App.tsx');
    const radios = read('src', 'radio', 'RadiosPage.tsx');
    // Writes: the core decides (policy::WRITE_ALLOWLIST); the UI offers the button only when the
    // preview says writes are enabled for that model, and calls execute from one place only.
    expect(radios).toMatch(/<Button variant="primary" disabled title="Writing is not enabled for this model" icon=\{<HardDriveDownload[^>]*\/>\}>Write to radio \(not enabled for this model\)<\/Button>/);
    expect(radios).toMatch(/\{preview\.writesEnabled\s*\?\s*<Button variant="primary" disabled=\{!receipt \|\| !port \|\| !!busy \|\| !approvedAt \|\| now - approvedAt > 115_000\}/);
    expect(radios.match(/client\.execute\(/g)?.length).toBe(1);
    expect(radios).toMatch(/async function doWrite\(\) \{[\s\S]*?client\.execute\(preview\.plan\.id, port\)/);
    expect(radios).toMatch(/<ConfirmDialog title="Write to radio" mode="click"/);
    expect(radios).toMatch(/if \(!native\) return [\s\S]{0,200}<Button disabled icon=\{<HardDriveDownload[^>]*\/>\}>Read device \(native app only\)<\/Button>/);
    expect(radios).toContain('Radio writes are limited.');
    expect(radios).toContain('experimental and not verified on hardware');
    expect(app).toMatch(/<Button disabled icon=\{<Headphones[^>]*\/>\}>Start receiver \(desktop app only\)<\/Button>/);
    expect(app).toContain('Hardware access disabled');
    // The policy sentence is defined once and shown by the always-visible status bar item.
    expect(read('src', 'pages', 'SettingsPage.tsx')).toContain("export const WRITE_POLICY_TEXT = 'Radio writes are limited to models that pass a supervised test (Baofeng BF-F8HP so far); AI hardware actions are not implemented; the Signal lab only receives.';");
    expect(app).toMatch(/import \{[^}]*\bWRITE_POLICY_TEXT\b[^}]*\} from '\.\/pages\/SettingsPage'/);
    expect(app).toMatch(/label: 'Writes: tested models only', title: WRITE_POLICY_TEXT/);
    expect(app).toMatch(/label: 'Browser preview · Hardware access disabled', title: '[^']*' \+ WRITE_POLICY_TEXT/);
  });
  it('the kit Button passes disabled straight to a native button', () => {
    const kit = read('src', 'ui', 'kit.tsx');
    expect(kit).toMatch(/export function Button\([^)]*\.\.\.rest[^)]*\)[^{]*\{\s*return <button type="button" \{\.\.\.rest\}/);
  });
  it('keeps DMR codeplug writes disabled and reads behind a typed confirmation', () => {
    const digital = read('src', 'dmr', 'DigitalPage.tsx');
    expect(digital).toMatch(/<Button variant="primary" disabled title="Radio writes are disabled in this build" icon=\{<HardDriveDownload[^>]*\/>\}>Write to radio \(disabled in this build\)<\/Button>/);
    expect(digital).toContain('Radio writes are disabled.');
    expect(digital).toContain('experimental and not verified on any hardware');
    expect(digital).not.toMatch(/execute\(/); // the UI never calls write_execute
    expect(digital).toContain('phrase={readConfirmationPhrase(readModel, port)}');
    expect(digital).toContain('phrase={preview.confirmationPhrase}');
  });
  it('keeps the assistant away from radio writes and from the network', () => {
    // The workspace, the floating parrot panel, their shared parts and the shared session.
    const assistantFiles = ['AssistantPage.tsx', 'Copilot.tsx', 'parts.tsx', 'session.tsx'];
    const client = read('src', 'services', 'agent.ts');
    for (const src of [...assistantFiles.map(f => read('src', 'assistant', f)), client]) {
      expect(src).not.toMatch(/write_preview|write_approve|write_execute|read_radio|dmr_|chirp_/);
      expect(src).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|11434|https?:\/\//);
    }
    // Proposals are applied from exactly one place in the whole UI: the session's approval
    // handler, which the user reaches only by pressing Apply (or Reject) on a plan.
    const applyCalls = walk('src', ['.ts', '.tsx']).filter(f => /client\.apply\(/.test(read(f)));
    expect(applyCalls).toEqual([join('src', 'assistant', 'session.tsx')]);
    const session = read('src', 'assistant', 'session.tsx');
    expect(session.match(/client\.apply\(/g)?.length).toBe(1);
    expect(session).toMatch(/const decide = useCallback\(async \(index: number, plan: PlanView, approve: boolean\) => \{[\s\S]*?if \(!approve\) \{ await client\.reject\(plan\.id\)[\s\S]*?client\.apply\(plan\.id\)/);
    for (const f of ['AssistantPage.tsx', 'Copilot.tsx', 'parts.tsx']) expect(read('src', 'assistant', f), f).not.toMatch(/\.apply\(|agent_apply|\.reject\(/);
    // Assistant suggestions are buttons; the Signal lab only fills in what the user pressed.
    expect(read('src', 'sdr', 'SignalLab.tsx')).not.toMatch(/tuneRequest[\s\S]{0,400}client\.start\(/);
    // No UI code talks to Ollama directly; only the Rust core does.
    for (const f of walk('src', ['.ts', '.tsx'])) expect(read(f), f).not.toMatch(/11434|api\/chat|api\/generate/);
  });
  it('reads from a radio only after an exact typed confirmation', () => {
    const radios = read('src', 'radio', 'RadiosPage.tsx');
    expect(radios).toContain('phrase={readConfirmationPhrase(readModel, port)}');
    expect(read('src', 'services', 'radio.ts')).toContain('`READ ${model} FROM ${port}`');
    // Reads confirm with one click (owner decision 2026-11-22); write approvals still need the typed phrase.
    // One-click dialogs: reads, and (My radios only) the final write confirmation, which opens only
    // after the typed approval. Approving a write plan always needs the typed phrase.
    expect(radios.match(/mode="click"/g)?.length).toBe(2);
    expect(read('src', 'dmr', 'DigitalPage.tsx').match(/mode="click"/g)?.length).toBe(1);
    for (const page of [radios, read('src', 'dmr', 'DigitalPage.tsx')]) {
      expect(page).toMatch(/<ConfirmDialog title=(?:"Read[^"]*"|\{readOverride \? 'Read anyway\?' : 'Read from radio'\}) mode="click" phrase=\{readConfirmationPhrase\(readModel, port\)\}/);
      expect(page).toMatch(/<ConfirmDialog title="Approve[^"]*" phrase=\{preview\.confirmationPhrase\}/);
    }
    expect(read('src-tauri', 'src', 'chirp.rs')).toContain('format!("READ {model} FROM {port}")');
  });
});

describe('outbound network (ADR-007)', () => {
  it('has one HTTP client, without defaults, using the platform TLS, and one justified network command', () => {
    const cargo = read('src-tauri', 'Cargo.toml');
    const http = cargo.split('\n').filter(l => /^\s*(ureq|reqwest|hyper|isahc|surf|attohttpc|curl)\b/.test(l));
    expect(http).toHaveLength(1);
    expect(http[0]).toMatch(/^ureq = \{ version = "3[^"]*", default-features = false, features = \["native-tls"\] \}$/);
    const lib = read('src-tauri', 'src', 'lib.rs');
    const block = lib.slice(lib.indexOf('pub const NETWORK'), lib.indexOf('];', lib.indexOf('pub const NETWORK')));
    expect([...block.matchAll(/\("([a-z_]+)",/g)].map(m => m[1])).toEqual(['sources_refresh']);
  });
});

describe('no hidden network calls from the web UI', () => {
  it('has no fetch/XHR/WebSocket/EventSource/beacon or remote URLs in src/ or index.html', () => {
    for (const f of [...walk('src', ['.ts', '.tsx', '.css']), 'index.html']) {
      const text = read(f);
      // A remote URL needs a host after "//"; a bare scheme (an input placeholder or a prefix check) is not one.
      expect(text, f).not.toMatch(/\bfetch\(|XMLHttpRequest|new WebSocket|EventSource|sendBeacon|@import\s+url|https?:\/\/(?!www\.w3\.org\/2000\/svg)[A-Za-z0-9[]/);
    }
  });
});

describe('normalized adapter errors', () => {
  it('maps every catalogue code to a user-facing title and recovery', () => {
    expect(ADAPTER_ERROR_CODES).toHaveLength(20);
    for (const code of ADAPTER_ERROR_CODES) {
      const e = normalizeError({ code, message: 'x' });
      expect(e.title).not.toBe('Unexpected error');
      expect(e.recovery.length).toBeGreaterThan(10);
    }
  });
  it('treats unknown codes and junk safely and bounds detail length', () => {
    expect(normalizeError({ code: 'EVIL', message: 'y'.repeat(5000) }).detail).toHaveLength(300);
    expect(normalizeError(undefined).title).toBe('Unexpected error');
    expect(normalizeError(new Error('boom')).detail).toBe('boom');
  });
});

describe('approved brand assets are byte-identical', () => {
  const manifest: { files: Record<string, string> } = JSON.parse(read('tests', 'fixtures', 'brand-sha256.json'));
  it('covers every SVG in public/brand', () => {
    const svgs = readdirSync(join(root, 'public', 'brand')).filter(f => f.endsWith('.svg')).sort();
    expect(svgs).toEqual(Object.keys(manifest.files).filter(f => f.endsWith('.svg')).sort());
  });
  for (const [file, sha] of Object.entries(manifest.files)) {
    it(file, () => expect(createHash('sha256').update(readFileSync(join(root, 'public', 'brand', file))).digest('hex')).toBe(sha));
  }
  it('UI references the approved logo and parrot files', () => {
    const app = read('src', 'App.tsx');
    for (const f of ['squawk-logo-horizontal-white-type.svg', 'squawk-parrot-full-color.svg', 'squawk-parrot-flat.svg']) expect(app).toContain(`/brand/${f}`);
    expect(read('index.html')).toContain('/brand/squawk-favicon.svg');
  });
});
