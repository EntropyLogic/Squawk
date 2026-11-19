/**
 * Strict structural parser for untrusted profile JSON (localStorage, file import,
 * adapter decode output, model proposals). It checks SHAPE and TYPES only and
 * bounds input size; semantic rules (ranges, lengths, cross references) live in
 * `validateProfile` so a draft with fixable mistakes is not silently discarded.
 *
 * Contract (enforced by tests/profile-schema.test.ts):
 *   parseProfile(x).ok && validateProfile(...) has no errors  ==>  x is valid per schemas/profile-v1.schema.json
 *   x valid per schema  ==>  parseProfile(x).ok and only cross-reference errors remain
 *
 * The parser never returns the caller's object: it rebuilds a fresh value with
 * known keys only, so prototype keys or extra fields cannot be smuggled through.
 */
import type { Channel, Contact, Mode, RadioProfile, Source, ValidationIssue, Zone } from './types';

export const PROFILE_SCHEMA_VERSION = 1 as const;

/** Hard denial-of-service bounds applied before any semantic validation. */
export const PARSE_LIMITS = {
  maxChannels: 4000,
  maxContacts: 250_000,
  maxZones: 1000,
  maxZoneChannels: 4000,
  maxStringLength: 4096,
  maxIssues: 50,
} as const;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

const MODES: readonly Mode[] = ['FM', 'NFM', 'AM', 'DMR', 'M17'];
const SOURCES: readonly Source[] = ['manual', 'import', 'agent-draft'];
const PROFILE_KEYS = ['schemaVersion', 'id', 'name', 'revision', 'targetRadioModel', 'channels', 'contacts', 'zones', 'updatedAt'] as const;
const CHANNEL_REQUIRED = ['id', 'name', 'rxMHz', 'txMHz', 'mode', 'source'] as const;
const CHANNEL_OPTIONAL = ['toneHz', 'colorCode', 'timeSlot', 'contactId'] as const;
const CONTACT_KEYS = ['id', 'name', 'dmrId', 'kind'] as const;
const ZONE_KEYS = ['id', 'name', 'channelIds'] as const;

class Issues {
  readonly list: ValidationIssue[] = [];
  add(code: string, path: string, detail: string) {
    if (this.list.length < PARSE_LIMITS.maxIssues) this.list.push({ code, detail: `${path}: ${detail}`, level: 'error' });
  }
}

const has = (obj: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Uses own-property checks only, so inherited or prototype keys are never trusted. */
function checkKeys(obj: Record<string, unknown>, required: readonly string[], optional: readonly string[], path: string, issues: Issues): boolean {
  let ok = true;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) { issues.add('parse.unknown-field', `${path}.${key}`, 'unknown field'); ok = false; }
  }
  for (const key of required) {
    if (!has(obj, key)) { issues.add('parse.missing-field', `${path}.${key}`, 'required field missing'); ok = false; }
  }
  return ok;
}

function str(obj: Record<string, unknown>, key: string, path: string, issues: Issues): string | undefined {
  const value = obj[key];
  if (typeof value !== 'string') { issues.add('parse.type', `${path}.${key}`, 'must be a string'); return undefined; }
  if (value.length > PARSE_LIMITS.maxStringLength) { issues.add('parse.too-long', `${path}.${key}`, `exceeds ${PARSE_LIMITS.maxStringLength} characters`); return undefined; }
  return value;
}

function num(obj: Record<string, unknown>, key: string, path: string, issues: Issues): number | undefined {
  const value = obj[key];
  if (typeof value !== 'number') { issues.add('parse.type', `${path}.${key}`, 'must be a number'); return undefined; }
  return value;
}

function oneOf<T extends string | number>(obj: Record<string, unknown>, key: string, allowed: readonly T[], path: string, issues: Issues): T | undefined {
  const value = obj[key];
  if (!(allowed as readonly unknown[]).includes(value)) { issues.add('parse.enum', `${path}.${key}`, `must be one of ${allowed.join(', ')}`); return undefined; }
  return value as T;
}

function arr(obj: Record<string, unknown>, key: string, max: number, path: string, issues: Issues): unknown[] | undefined {
  const value = obj[key];
  if (!Array.isArray(value)) { issues.add('parse.type', `${path}.${key}`, 'must be an array'); return undefined; }
  if (value.length > max) { issues.add('parse.too-many', `${path}.${key}`, `exceeds ${max} items`); return undefined; }
  return value;
}

function parseChannel(raw: unknown, path: string, issues: Issues): Channel | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, CHANNEL_REQUIRED, CHANNEL_OPTIONAL, path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const rxMHz = num(raw, 'rxMHz', path, issues);
  // txMHz must be present: null is the explicit receive-only marker; absence is not.
  let txMHz: number | null | undefined;
  if (has(raw, 'txMHz')) {
    if (raw.txMHz === null) txMHz = null;
    else txMHz = num(raw, 'txMHz', path, issues);
  }
  const mode = oneOf(raw, 'mode', MODES, path, issues);
  const source = oneOf(raw, 'source', SOURCES, path, issues);
  const channel: Channel = { id: id ?? '', name: name ?? '', rxMHz: rxMHz ?? 0, txMHz: txMHz ?? null, mode: mode ?? 'FM', source: source ?? 'manual' };
  if (has(raw, 'toneHz')) { const v = num(raw, 'toneHz', path, issues); if (v !== undefined) channel.toneHz = v; }
  if (has(raw, 'colorCode')) { const v = num(raw, 'colorCode', path, issues); if (v !== undefined) channel.colorCode = v; }
  if (has(raw, 'timeSlot')) { const v = oneOf(raw, 'timeSlot', [1, 2] as const, path, issues); if (v !== undefined) channel.timeSlot = v; }
  if (has(raw, 'contactId')) { const v = str(raw, 'contactId', path, issues); if (v !== undefined) channel.contactId = v; }
  return issues.list.length === before ? channel : undefined;
}

function parseContact(raw: unknown, path: string, issues: Issues): Contact | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, CONTACT_KEYS, [], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const dmrId = num(raw, 'dmrId', path, issues);
  const kind = oneOf(raw, 'kind', ['group', 'private'] as const, path, issues);
  return issues.list.length === before ? { id: id!, name: name!, dmrId: dmrId!, kind: kind! } : undefined;
}

function parseZone(raw: unknown, path: string, issues: Issues): Zone | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, ZONE_KEYS, [], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const ids = arr(raw, 'channelIds', PARSE_LIMITS.maxZoneChannels, path, issues);
  const channelIds: string[] = [];
  ids?.forEach((v, i) => {
    if (typeof v !== 'string' || v.length > PARSE_LIMITS.maxStringLength) issues.add('parse.type', `${path}.channelIds[${i}]`, 'must be a string');
    else channelIds.push(v);
  });
  return issues.list.length === before ? { id: id!, name: name!, channelIds } : undefined;
}

export function parseProfile(input: unknown): ParseResult<RadioProfile> {
  const issues = new Issues();
  if (!isRecord(input)) return { ok: false, issues: [{ code: 'parse.type', detail: 'profile: must be a JSON object', level: 'error' }] };
  if (input.schemaVersion !== PROFILE_SCHEMA_VERSION) {
    return { ok: false, issues: [{ code: 'schema.version', detail: `profile.schemaVersion: unsupported version ${JSON.stringify(input.schemaVersion ?? null)}; this build reads version ${PROFILE_SCHEMA_VERSION}`, level: 'error' }] };
  }
  checkKeys(input, PROFILE_KEYS, [], 'profile', issues);
  const id = str(input, 'id', 'profile', issues);
  const name = str(input, 'name', 'profile', issues);
  const revision = num(input, 'revision', 'profile', issues);
  let targetRadioModel: string | null | undefined;
  if (has(input, 'targetRadioModel')) {
    targetRadioModel = input.targetRadioModel === null ? null : str(input, 'targetRadioModel', 'profile', issues);
  }
  const updatedAt = str(input, 'updatedAt', 'profile', issues);
  const channels = (arr(input, 'channels', PARSE_LIMITS.maxChannels, 'profile', issues) ?? []).map((c, i) => parseChannel(c, `channels[${i}]`, issues));
  const contacts = (arr(input, 'contacts', PARSE_LIMITS.maxContacts, 'profile', issues) ?? []).map((c, i) => parseContact(c, `contacts[${i}]`, issues));
  const zones = (arr(input, 'zones', PARSE_LIMITS.maxZones, 'profile', issues) ?? []).map((z, i) => parseZone(z, `zones[${i}]`, issues));
  if (issues.list.length) return { ok: false, issues: issues.list };
  return {
    ok: true,
    value: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      id: id!, name: name!, revision: revision!, targetRadioModel: targetRadioModel ?? null,
      channels: channels as Channel[], contacts: contacts as Contact[], zones: zones as Zone[],
      updatedAt: updatedAt!,
    },
  };
}

/** Parse a JSON string with a byte bound; never throws. */
export function parseProfileJson(text: string, maxBytes = 32 * 1024 * 1024): ParseResult<RadioProfile> {
  if (text.length > maxBytes) return { ok: false, issues: [{ code: 'parse.too-large', detail: `profile JSON exceeds ${maxBytes} bytes`, level: 'error' }] };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, issues: [{ code: 'parse.json', detail: 'profile is not valid JSON', level: 'error' }] }; }
  return parseProfile(value);
}
