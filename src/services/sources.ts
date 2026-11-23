/**
 * Repeater lists from sources the user chose (Phase 3 retrieval, ADR-007). Native app only.
 * `refresh` is the only call that reaches the internet, and only for a web source the user added.
 */
import type { Invoke } from './repository';

export interface SourceMeta {
  id: string; name: string; kind: 'file' | 'url'; origin: string; licenceNote: string; createdAt: string;
  importedAt: string | null; contentSha256: string | null; contentBytes: number | null; format: string | null; recordCount: number;
}
export interface ImportOutcome { source: SourceMeta; skipped: number; skippedExamples: string[] }
export interface RepeaterHit {
  sourceId: string; sourceName: string; sourceKind: 'file' | 'url'; origin: string; importedAt: string | null; row: number;
  name: string; callsign: string | null; location: string | null; outputHz: number; inputHz: number | null;
  accessToneHz: number | null; outputToneHz: number | null; dcsCode: number | null; mode: string; comment: string | null;
  /** Where the list puts the repeater, when it says (used for "near" and route searches). */
  lat?: number | null; lon?: number | null;
}
export const BANDS = ['10m', '6m', '2m', '1.25m', '70cm', '33cm', '23cm'] as const;
/** A NOAA weather channel for the town searched near (best first), from NOAA's transmitter list. */
export interface WeatherPick { channel: string; mhz: number; callsign: string; site: string; powerW: number; distanceKm: number; reception: 'good' | 'fair' | 'weak' }
/** A repeater from the library's search, with its distance from the town searched near. */
export interface LookupHit extends RepeaterHit { distanceKm: number | null }
export interface Lookup {
  method: 'near' | 'text' | 'frequency' | 'none';
  /** located: from coordinates; town-name: matched by name (list has no coordinates). */
  place: { label: string; status: 'located' | 'town-name' | 'ambiguous' | 'not-found' } | null;
  results: LookupHit[];
  /** The best NOAA weather channels at the place, when it was located. */
  weather: WeatherPick[];
  /** How many repeater lists the user has. */
  sources: number;
}

export class SourcesClient {
  constructor(private readonly invoke: Invoke) {}
  list() { return this.invoke<SourceMeta[]>('sources_list'); }
  importFile(name: string, licenceNote: string, acknowledged: boolean, fileName: string, contentB64: string) {
    return this.invoke<ImportOutcome>('sources_import_file', { name, licenceNote, acknowledged, fileName, contentB64 });
  }
  addWeb(name: string, url: string, licenceNote: string, acknowledged: boolean) { return this.invoke<SourceMeta>('sources_add_web', { name, url, licenceNote, acknowledged }); }
  /** Library search: near a town (closest first), by text, or by a typed frequency ("146.94"). Local only. */
  lookup(query: string | null, near: string | null, radiusKm: number, band: string | null, limit = 60) { return this.invoke<Lookup>('repeaters_lookup', { query, near, radiusKm, band, limit }); }
  /** Records a built-in source ("hearham"); nothing is downloaded until refresh(). */
  addPreset(preset: 'hearham', acknowledged: boolean) { return this.invoke<SourceMeta>('sources_add_preset', { preset, acknowledged }); }
  refresh(sourceId: string) { return this.invoke<ImportOutcome>('sources_refresh', { sourceId }); }
  remove(sourceId: string) { return this.invoke<void>('sources_remove', { sourceId }); }
  search(query: string | null, band: string | null, mode: string | null, limit = 50) { return this.invoke<RepeaterHit[]>('repeaters_search', { query, band, mode, limit }); }
}

export const mhzText = (hz: number | null) => hz === null ? '—' : `${(hz / 1e6).toFixed(4)} MHz`;
/** Host of a web source or the file name, for display. */
export const originText = (s: { kind: string; origin: string }) => s.kind === 'url' ? s.origin.replace(/^https:\/\//, '').split(/[/?#]/)[0] : s.origin;
