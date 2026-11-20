/**
 * Strict structural parser for untrusted profile JSON (localStorage, file import,
 * adapter decode output, model proposals). It checks SHAPE and TYPES only and
 * bounds input size; semantic rules (ranges, lengths, cross references) live in
 * `validateProfile` so a draft with fixable mistakes is not silently discarded.
 *
 * Reads schema v3 natively and migrates v1/v2 documents on read (v1 toneHz -> txSquelch;
 * v1/v2 gain empty radioIds/groupLists). Fields from newer versions are rejected in older documents.
 *
 * Contract (enforced by tests/profile-schema.test.ts):
 *   parseProfile(x).ok && validateProfile(...) has no errors  ==>  x is valid per schemas/profile-v3.schema.json
 *   x valid per the v3 schema  ==>  parseProfile(x).ok and only NON_SCHEMA_RULES errors remain
 *
 * The parser never returns the caller's object: it rebuilds a fresh value with
 * known keys only, so prototype keys or extra fields cannot be smuggled through.
 */
import type { Channel, Contact, ContactKind, GroupList, Mode, RadioIdEntry, RadioProfile, Source, Squelch, ValidationIssue, Zone } from './types';
import { ADMITS, MODES } from './types';

export const PROFILE_SCHEMA_VERSION = 3 as const;
export const SUPPORTED_READ_VERSIONS = [1, 2, 3] as const;
type Version = 1 | 2 | 3;

/** Hard denial-of-service bounds applied before any semantic validation. */
export const PARSE_LIMITS = {
  maxChannels: 4000,
  maxContacts: 250_000,
  maxZones: 1000,
  maxZoneChannels: 4000,
  maxRadioIds: 1000,
  maxGroupLists: 1000,
  maxGroupListContacts: 4000,
  maxStringLength: 4096,
  maxIssues: 50,
} as const;

export type ParseResult<T> = { ok: true; value: T; migratedFrom?: 1 | 2 } | { ok: false; issues: ValidationIssue[] };

const V1_MODES: readonly Mode[] = ['FM', 'NFM', 'AM', 'DMR', 'M17'];
const SOURCES: readonly Source[] = ['manual', 'import', 'agent-draft'];
const BASE_KEYS = ['schemaVersion', 'id', 'name', 'revision', 'targetRadioModel', 'channels', 'contacts', 'zones', 'updatedAt'];
const PROFILE_REQUIRED: Record<Version, readonly string[]> = { 1: BASE_KEYS, 2: BASE_KEYS, 3: [...BASE_KEYS, 'radioIds', 'groupLists'] };
const PROFILE_OPTIONAL: Record<Version, readonly string[]> = { 1: [], 2: [], 3: ['defaultRadioId'] };
const CHANNEL_REQUIRED = ['id', 'name', 'rxMHz', 'txMHz', 'mode', 'source'] as const;
const V2_CHANNEL_OPTIONAL = ['txSquelch', 'rxSquelch', 'scanSkip', 'slot', 'colorCode', 'timeSlot', 'contactId'];
const CHANNEL_OPTIONAL: Record<Version, readonly string[]> = {
  1: ['toneHz', 'colorCode', 'timeSlot', 'contactId'],
  2: V2_CHANNEL_OPTIONAL,
  3: [...V2_CHANNEL_OPTIONAL, 'groupListId', 'radioId', 'admit'],
};
const CONTACT_KEYS = ['id', 'name', 'dmrId', 'kind'] as const;
const CONTACT_KINDS: Record<Version, readonly ContactKind[]> = { 1: ['group', 'private'], 2: ['group', 'private'], 3: ['group', 'private', 'all-call'] };
const ZONE_KEYS = ['id', 'name', 'channelIds'] as const;
const ZONE_OPTIONAL: Record<Version, readonly string[]> = { 1: [], 2: [], 3: ['channelIdsB'] };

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

function bool(obj: Record<string, unknown>, key: string, path: string, issues: Issues): boolean | undefined {
  const value = obj[key];
  if (typeof value !== 'boolean') { issues.add('parse.type', `${path}.${key}`, 'must be true or false'); return undefined; }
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

function parseSquelch(raw: unknown, path: string, issues: Issues): Squelch | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  const type = oneOf(raw, 'type', ['ctcss', 'dcs'] as const, path, issues);
  if (type === 'ctcss') {
    checkKeys(raw, ['type', 'hz'], [], path, issues);
    const hz = num(raw, 'hz', path, issues);
    return issues.list.length === before ? { type, hz: hz! } : undefined;
  }
  if (type === 'dcs') {
    checkKeys(raw, ['type', 'code', 'polarity'], [], path, issues);
    const code = num(raw, 'code', path, issues);
    const polarity = oneOf(raw, 'polarity', ['N', 'I'] as const, path, issues);
    return issues.list.length === before ? { type, code: code!, polarity: polarity! } : undefined;
  }
  return undefined;
}

function parseChannel(raw: unknown, version: Version, path: string, issues: Issues): Channel | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, CHANNEL_REQUIRED, CHANNEL_OPTIONAL[version], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const rxMHz = num(raw, 'rxMHz', path, issues);
  // txMHz must be present: null is the explicit receive-only marker; absence is not.
  let txMHz: number | null | undefined;
  if (has(raw, 'txMHz')) txMHz = raw.txMHz === null ? null : num(raw, 'txMHz', path, issues);
  const mode = oneOf(raw, 'mode', version === 1 ? V1_MODES : MODES, path, issues);
  const source = oneOf(raw, 'source', SOURCES, path, issues);
  const channel: Channel = { id: id ?? '', name: name ?? '', rxMHz: rxMHz ?? 0, txMHz: txMHz ?? null, mode: mode ?? 'FM', source: source ?? 'manual' };
  if (version === 1 && has(raw, 'toneHz')) {
    // v1 -> v2 migration: the v1 single tone was the transmit (encode) CTCSS tone.
    const v = num(raw, 'toneHz', path, issues);
    if (v !== undefined) channel.txSquelch = { type: 'ctcss', hz: v };
  }
  if (has(raw, 'txSquelch')) { const v = parseSquelch(raw.txSquelch, `${path}.txSquelch`, issues); if (v) channel.txSquelch = v; }
  if (has(raw, 'rxSquelch')) { const v = parseSquelch(raw.rxSquelch, `${path}.rxSquelch`, issues); if (v) channel.rxSquelch = v; }
  if (has(raw, 'scanSkip')) { const v = bool(raw, 'scanSkip', path, issues); if (v !== undefined) channel.scanSkip = v; }
  if (has(raw, 'slot')) { const v = num(raw, 'slot', path, issues); if (v !== undefined) channel.slot = v; }
  if (has(raw, 'colorCode')) { const v = num(raw, 'colorCode', path, issues); if (v !== undefined) channel.colorCode = v; }
  if (has(raw, 'timeSlot')) { const v = oneOf(raw, 'timeSlot', [1, 2] as const, path, issues); if (v !== undefined) channel.timeSlot = v; }
  if (has(raw, 'contactId')) { const v = str(raw, 'contactId', path, issues); if (v !== undefined) channel.contactId = v; }
  if (has(raw, 'groupListId')) { const v = str(raw, 'groupListId', path, issues); if (v !== undefined) channel.groupListId = v; }
  if (has(raw, 'radioId')) { const v = str(raw, 'radioId', path, issues); if (v !== undefined) channel.radioId = v; }
  if (has(raw, 'admit')) { const v = oneOf(raw, 'admit', ADMITS, path, issues); if (v !== undefined) channel.admit = v; }
  return issues.list.length === before ? channel : undefined;
}

function parseContact(raw: unknown, version: Version, path: string, issues: Issues): Contact | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, CONTACT_KEYS, [], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const dmrId = num(raw, 'dmrId', path, issues);
  const kind = oneOf(raw, 'kind', CONTACT_KINDS[version], path, issues);
  return issues.list.length === before ? { id: id!, name: name!, dmrId: dmrId!, kind: kind! } : undefined;
}

function idList(raw: Record<string, unknown>, key: string, max: number, path: string, issues: Issues): string[] {
  const out: string[] = [];
  arr(raw, key, max, path, issues)?.forEach((v, i) => {
    if (typeof v !== 'string' || v.length > PARSE_LIMITS.maxStringLength) issues.add('parse.type', `${path}.${key}[${i}]`, 'must be a string');
    else out.push(v);
  });
  return out;
}

function parseZone(raw: unknown, version: Version, path: string, issues: Issues): Zone | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, ZONE_KEYS, ZONE_OPTIONAL[version], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const channelIds = idList(raw, 'channelIds', PARSE_LIMITS.maxZoneChannels, path, issues);
  const zone: Zone = { id: id ?? '', name: name ?? '', channelIds };
  if (has(raw, 'channelIdsB')) zone.channelIdsB = idList(raw, 'channelIdsB', PARSE_LIMITS.maxZoneChannels, path, issues);
  return issues.list.length === before ? zone : undefined;
}

function parseRadioId(raw: unknown, path: string, issues: Issues): RadioIdEntry | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, ['id', 'name', 'dmrId'], [], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const dmrId = num(raw, 'dmrId', path, issues);
  return issues.list.length === before ? { id: id!, name: name!, dmrId: dmrId! } : undefined;
}

function parseGroupList(raw: unknown, path: string, issues: Issues): GroupList | undefined {
  if (!isRecord(raw)) { issues.add('parse.type', path, 'must be an object'); return undefined; }
  const before = issues.list.length;
  checkKeys(raw, ['id', 'name', 'contactIds'], [], path, issues);
  const id = str(raw, 'id', path, issues);
  const name = str(raw, 'name', path, issues);
  const contactIds = idList(raw, 'contactIds', PARSE_LIMITS.maxGroupListContacts, path, issues);
  return issues.list.length === before ? { id: id!, name: name!, contactIds } : undefined;
}

export function parseProfile(input: unknown): ParseResult<RadioProfile> {
  const issues = new Issues();
  if (!isRecord(input)) return { ok: false, issues: [{ code: 'parse.type', detail: 'profile: must be a JSON object', level: 'error' }] };
  const version = input.schemaVersion;
  if (version !== 1 && version !== 2 && version !== 3) {
    return { ok: false, issues: [{ code: 'schema.version', detail: `profile.schemaVersion: unsupported version ${JSON.stringify(version ?? null)}; this build reads versions ${SUPPORTED_READ_VERSIONS.join(' and ')}`, level: 'error' }] };
  }
  checkKeys(input, PROFILE_REQUIRED[version], PROFILE_OPTIONAL[version], 'profile', issues);
  const id = str(input, 'id', 'profile', issues);
  const name = str(input, 'name', 'profile', issues);
  const revision = num(input, 'revision', 'profile', issues);
  let targetRadioModel: string | null | undefined;
  if (has(input, 'targetRadioModel')) targetRadioModel = input.targetRadioModel === null ? null : str(input, 'targetRadioModel', 'profile', issues);
  const updatedAt = str(input, 'updatedAt', 'profile', issues);
  const channels = (arr(input, 'channels', PARSE_LIMITS.maxChannels, 'profile', issues) ?? []).map((c, i) => parseChannel(c, version, `channels[${i}]`, issues));
  const contacts = (arr(input, 'contacts', PARSE_LIMITS.maxContacts, 'profile', issues) ?? []).map((c, i) => parseContact(c, version, `contacts[${i}]`, issues));
  const zones = (arr(input, 'zones', PARSE_LIMITS.maxZones, 'profile', issues) ?? []).map((z, i) => parseZone(z, version, `zones[${i}]`, issues));
  const radioIds = version === 3 ? (arr(input, 'radioIds', PARSE_LIMITS.maxRadioIds, 'profile', issues) ?? []).map((r, i) => parseRadioId(r, `radioIds[${i}]`, issues)) : [];
  const groupLists = version === 3 ? (arr(input, 'groupLists', PARSE_LIMITS.maxGroupLists, 'profile', issues) ?? []).map((g, i) => parseGroupList(g, `groupLists[${i}]`, issues)) : [];
  const defaultRadioId = version === 3 && has(input, 'defaultRadioId') ? str(input, 'defaultRadioId', 'profile', issues) : undefined;
  if (issues.list.length) return { ok: false, issues: issues.list };
  const value: RadioProfile = {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    id: id!, name: name!, revision: revision!, targetRadioModel: targetRadioModel ?? null,
    channels: channels as Channel[], contacts: contacts as Contact[], zones: zones as Zone[],
    radioIds: radioIds as RadioIdEntry[], groupLists: groupLists as GroupList[],
    updatedAt: updatedAt!,
  };
  if (defaultRadioId !== undefined) value.defaultRadioId = defaultRadioId;
  return version === 3 ? { ok: true, value } : { ok: true, value, migratedFrom: version };
}

/** Parse a JSON string with a byte bound; never throws. */
export function parseProfileJson(text: string, maxBytes = 32 * 1024 * 1024): ParseResult<RadioProfile> {
  if (text.length > maxBytes) return { ok: false, issues: [{ code: 'parse.too-large', detail: `profile JSON exceeds ${maxBytes} bytes`, level: 'error' }] };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, issues: [{ code: 'parse.json', detail: 'profile is not valid JSON', level: 'error' }] }; }
  return parseProfile(value);
}
