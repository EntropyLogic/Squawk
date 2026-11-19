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
const FORBIDDEN_COMMAND_WORDS = ['write', 'flash', 'transmit', 'upload', 'shell', 'exec', 'spawn', 'serial', 'usb', 'firmware', 'worker'];

describe('native command surface', () => {
  const lib = read('src-tauri', 'src', 'lib.rs');
  const handler = lib.slice(lib.indexOf('generate_handler![') + 'generate_handler!['.length);
  const registered = handler.slice(0, handler.indexOf(']')).split(',').map(s => s.trim()).filter(Boolean);

  it('registers only storage/status commands', () => {
    expect(registered.sort()).toEqual([...NATIVE_COMMANDS].sort());
    for (const c of registered) for (const bad of FORBIDDEN_COMMAND_WORDS) expect(c).not.toContain(bad);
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
  it('keeps hardware buttons disabled in the UI', () => {
    const app = read('src', 'App.tsx');
    expect(app).toMatch(/<button className="secondary" disabled><HardDriveDownload[^>]*\/> Read device \(not implemented\)<\/button>/);
    expect(app).toMatch(/<button className="subtle-button" disabled><Headphones[^>]*\/> Start receiver \(Phase 4\)<\/button>/);
    expect(app).toContain('Hardware access disabled');
    expect(app).toContain('No USB radio writes, live SDR sampling, or AI hardware actions are implemented.');
  });
});

describe('no hidden network calls from the web UI', () => {
  it('has no fetch/XHR/WebSocket/EventSource/beacon or remote URLs in src/ or index.html', () => {
    for (const f of [...walk('src', ['.ts', '.tsx', '.css']), 'index.html']) {
      const text = read(f);
      expect(text, f).not.toMatch(/\bfetch\(|XMLHttpRequest|new WebSocket|EventSource|sendBeacon|@import\s+url|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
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
