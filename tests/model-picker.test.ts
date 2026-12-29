/**
 * The radio model pickers. They must not rely on <datalist>: the macOS app's WebKit view
 * shows no datalist suggestions, which made every radio model look unsupported (found in
 * the first supervised read, 2026-11-22).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { filterModels } from '../src/radio/ModelPicker';
import type { ModelInfo } from '../src/services/radio';

const m = (id: string, vendor: string, model: string, variant = ''): ModelInfo => ({ id, vendor, model, variant, cloneMode: true });
const MODELS = [m('Baofeng_UV-5R', 'Baofeng', 'UV-5R'), m('Baofeng_BF-F8HP', 'Baofeng', 'BF-F8HP'), m('Baofeng_UV-82', 'Baofeng', 'UV-82'),
  m('Kenwood_TH-D74', 'Kenwood', 'TH-D74'), m('qdmr:gd77', 'Radioddity', 'GD-77'), m('Baofeng_UV-5G_Mini', 'Baofeng', 'UV-5G Mini')];

describe('model search', () => {
  it('matches vendor, model and id words, with or without punctuation', () => {
    expect(filterModels(MODELS, 'baofeng').length).toBe(4);
    expect(filterModels(MODELS, 'uv5r').map(x => x.id)).toEqual(['Baofeng_UV-5R']);
    expect(filterModels(MODELS, 'Baofeng UV-5R').map(x => x.id)).toEqual(['Baofeng_UV-5R']);
    expect(filterModels(MODELS, 'f8hp').map(x => x.id)).toEqual(['Baofeng_BF-F8HP']);
    expect(filterModels(MODELS, 'gd77').map(x => x.id)).toEqual(['qdmr:gd77']);
    expect(filterModels(MODELS, '5g mini').map(x => x.id)).toEqual(['Baofeng_UV-5G_Mini']);
    expect(filterModels(MODELS, '  ')).toHaveLength(MODELS.length);
    expect(filterModels(MODELS, 'motorola')).toEqual([]);
  });
  it('no UI code uses <datalist> (it shows nothing in the macOS app window)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap(n => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith('.tsx') ? [join(d, n)] : []);
    for (const f of walk(join(process.cwd(), 'src'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/<datalist|\blist=\{/);
  });
});
