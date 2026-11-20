import type { Channel, Contact, GroupList, RadioIdEntry, RadioProfile, Squelch, ValidationIssue, Zone } from './types';
import { MODES } from './types';
import { isStandardDcs, isStandardTone } from './standards';

/**
 * Semantic validation for the portable profile. This is NOT device, capacity or
 * legal validation; adapters add model-specific checks in later phases.
 *
 * The same rule codes are implemented by the authoritative Rust core
 * (src-tauri/src/profile.rs) and pinned by tests/fixtures/profiles/conformance.json.
 */
const knownModes: ReadonlySet<string> = new Set(MODES);
export const ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
export const MAX_MHZ = 6000;
export const DMR_ID_MAX = 16_777_215;
/** Reserved DMR all-call ID (0xFFFFFF). */
export const DMR_ALL_CALL = 16_777_215;
export const LIMITS = { profileName: 70, channelName: 32, contactName: 64, zoneName: 70, targetModel: 120, slotMax: 99_999 } as const;
/** RFC 3339 date-time with mandatory offset; no leap seconds. Same pattern is in the JSON Schema and Rust core. */
export const RFC3339_PATTERN = '^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])[Tt](?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?(?:[Zz]|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$';
const RFC3339 = new RegExp(RFC3339_PATTERN);
export function isRfc3339DateTime(s: string): boolean {
  if (!RFC3339.test(s)) return false;
  const year = Number(s.slice(0, 4)), month = Number(s.slice(5, 7)), day = Number(s.slice(8, 10));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= days;
}

/**
 * Rule codes that JSON Schema cannot express (cross references, uniqueness of
 * ids across objects, 1 Hz storage precision). Every other error code has a
 * schema equivalent; tests/profile-schema.test.ts checks that equivalence.
 */
export const NON_SCHEMA_RULES: ReadonlySet<string> = new Set([
  'channels.duplicate-id', 'contacts.duplicate-id', 'zones.duplicate-id',
  'zone.bad-reference', 'dmr.contact', 'channel.precision', 'channels.duplicate-slot',
  'radio-ids.duplicate-id', 'group-lists.duplicate-id', 'group-list.bad-reference', 'dmr.group-list', 'dmr.radio-id-ref', 'dmr.default-radio-id',
]);

/** Count Unicode code points, matching JSON Schema maxLength semantics. */
const cpLength = (s: string) => [...s].length;
const goodName = (s: string, max: number) => s.trim().length > 0 && cpLength(s) <= max;
const inRange = (f: number) => Number.isFinite(f) && f > 0 && f <= MAX_MHZ;
/** Storage keeps integer hertz; anything finer than 1 Hz would be silently rounded. */
export const isHzPrecise = (mhz: number) => Math.abs(mhz * 1e6 - Math.round(mhz * 1e6)) < 1e-3;

function err(code: string, detail: string): ValidationIssue { return { code, detail, level: 'error' }; }

function validateSquelch(s: Squelch, which: 'transmit' | 'receive', name: string, out: ValidationIssue[]) {
  if (s.type === 'ctcss' && !isStandardTone(s.hz)) out.push(err('squelch.ctcss', `${name}: ${which} CTCSS tone ${s.hz} Hz is not one of the 50 standard tones`));
  if (s.type === 'dcs' && !isStandardDcs(s.code)) out.push(err('squelch.dcs', `${name}: ${which} DCS code ${s.code} is not one of the 104 standard codes`));
}

export function validateChannel(ch: Channel): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ID_PATTERN.test(ch.id)) errors.push(err('id.format', `Channel id "${ch.id.slice(0, 70)}" must be 1–64 characters of A–Z, a–z, 0–9, . _ : -`));
  if (!goodName(ch.name, LIMITS.channelName)) errors.push(err('channel.name', 'Channel name must be 1–32 characters'));
  if (!knownModes.has(ch.mode)) errors.push(err('channel.mode', 'Unsupported channel mode'));
  if (!inRange(ch.rxMHz)) errors.push(err('channel.rx', 'Invalid receive frequency'));
  else if (!isHzPrecise(ch.rxMHz)) errors.push(err('channel.precision', `${ch.name}: receive frequency is finer than 1 Hz`));
  if (ch.txMHz !== null) {
    if (!inRange(ch.txMHz)) errors.push(err('channel.tx', 'Invalid transmit frequency'));
    else if (!isHzPrecise(ch.txMHz)) errors.push(err('channel.precision', `${ch.name}: transmit frequency is finer than 1 Hz`));
    if (ch.source === 'agent-draft') errors.push(err('channel.agent-tx', 'Assistant-drafted channels must be receive-only (txMHz null); a person must enter any transmit frequency'));
    errors.push({ code: 'channel.tx-review', detail: 'Transmit capability requires regional/license and device-specific authorization checks before writing', level: 'warning' });
  }
  if (ch.txSquelch) validateSquelch(ch.txSquelch, 'transmit', ch.name, errors);
  if (ch.rxSquelch) validateSquelch(ch.rxSquelch, 'receive', ch.name, errors);
  if (ch.txSquelch && ch.txMHz === null) errors.push({ code: 'squelch.tx-on-rx-only', detail: `${ch.name}: transmit signalling is set but the channel is receive-only; it has no effect`, level: 'warning' });
  if (ch.slot !== undefined && !(Number.isInteger(ch.slot) && ch.slot >= 0 && ch.slot <= LIMITS.slotMax)) errors.push(err('channel.slot', `${ch.name}: memory slot must be an integer from 0 to ${LIMITS.slotMax}`));
  if (ch.colorCode !== undefined && !(Number.isInteger(ch.colorCode) && ch.colorCode >= 0 && ch.colorCode <= 15)) errors.push(err('dmr.color-code', 'DMR color code must be 0–15'));
  if (ch.contactId !== undefined && !ID_PATTERN.test(ch.contactId)) errors.push(err('id.format', `Channel ${ch.name} contact reference has an invalid id format`));
  if (ch.groupListId !== undefined && !ID_PATTERN.test(ch.groupListId)) errors.push(err('id.format', `Channel ${ch.name} group list reference has an invalid id format`));
  if (ch.radioId !== undefined && !ID_PATTERN.test(ch.radioId)) errors.push(err('id.format', `Channel ${ch.name} radio ID reference has an invalid id format`));
  if (ch.mode === 'DMR') {
    if (ch.colorCode === undefined) errors.push(err('dmr.color-code', 'DMR color code must be 0–15'));
    if (ch.timeSlot !== 1 && ch.timeSlot !== 2) errors.push(err('dmr.time-slot', 'DMR time slot must be 1 or 2'));
  }
  return errors;
}

export function validateContact(c: Contact): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ID_PATTERN.test(c.id)) errors.push(err('id.format', 'Contact id has an invalid format'));
  if (!goodName(c.name, LIMITS.contactName)) errors.push(err('contact.name', 'Contact name must be 1–64 characters'));
  if (!Number.isInteger(c.dmrId) || c.dmrId < 1 || c.dmrId > DMR_ID_MAX) errors.push(err('dmr.contact-id', `${c.name.slice(0, 64)}: DMR ID must be an integer from 1 to ${DMR_ID_MAX}`));
  else if (c.kind === 'all-call' && c.dmrId !== DMR_ALL_CALL) errors.push(err('dmr.all-call', `${c.name.slice(0, 64)}: an all-call contact must use DMR ID ${DMR_ALL_CALL}`));
  return errors;
}

export function validateRadioId(r: RadioIdEntry): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ID_PATTERN.test(r.id)) errors.push(err('id.format', 'Radio ID entry has an invalid id format'));
  if (!goodName(r.name, LIMITS.contactName)) errors.push(err('radio-id.name', 'Radio ID name must be 1–64 characters'));
  if (!Number.isInteger(r.dmrId) || r.dmrId < 1 || r.dmrId > DMR_ID_MAX) errors.push(err('dmr.radio-id', `Radio ID must be an integer from 1 to ${DMR_ID_MAX}`));
  return errors;
}

export function validateGroupList(g: GroupList): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ID_PATTERN.test(g.id)) errors.push(err('id.format', 'Group list has an invalid id format'));
  if (!goodName(g.name, LIMITS.zoneName)) errors.push(err('group-list.name', 'Group list name must be 1–70 characters'));
  if (new Set(g.contactIds).size !== g.contactIds.length) errors.push(err('group-list.duplicate-contact', `Group list ${g.name.slice(0, 70)} lists a contact more than once`));
  return errors;
}

export function validateZone(z: Zone): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ID_PATTERN.test(z.id)) errors.push(err('id.format', 'Zone id has an invalid format'));
  if (!goodName(z.name, LIMITS.zoneName)) errors.push(err('zone.name', 'Zone name must be 1–70 characters'));
  if (new Set(z.channelIds).size !== z.channelIds.length) errors.push(err('zone.duplicate-channel', `Zone ${z.name.slice(0, 70)} lists a channel more than once`));
  if (z.channelIdsB && new Set(z.channelIdsB).size !== z.channelIdsB.length) errors.push(err('zone.duplicate-channel', `Zone ${z.name.slice(0, 70)} list B lists a channel more than once`));
  return errors;
}

export function validateProfile(profile: RadioProfile): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (profile.schemaVersion !== 3) issues.push(err('schema.version', 'Unsupported profile version'));
  if (profile.defaultRadioId !== undefined && !ID_PATTERN.test(profile.defaultRadioId)) issues.push(err('id.format', 'Default radio ID reference has an invalid id format'));
  if (!ID_PATTERN.test(profile.id)) issues.push(err('id.format', 'Profile id has an invalid format'));
  if (!goodName(profile.name, LIMITS.profileName)) issues.push(err('profile.name', 'Profile name must be 1–70 characters'));
  if (!Number.isInteger(profile.revision) || profile.revision < 1) issues.push(err('profile.revision', 'Profile revision must be a positive integer'));
  if (profile.targetRadioModel !== null && cpLength(profile.targetRadioModel) > LIMITS.targetModel) issues.push(err('profile.target-model', 'Target radio model must be at most 120 characters'));
  if (!isRfc3339DateTime(profile.updatedAt)) issues.push(err('profile.updated-at', 'updatedAt must be an RFC 3339 date-time'));

  issues.push(...profile.channels.flatMap(validateChannel));
  issues.push(...profile.contacts.flatMap(validateContact));
  issues.push(...profile.zones.flatMap(validateZone));
  issues.push(...profile.radioIds.flatMap(validateRadioId));
  issues.push(...profile.groupLists.flatMap(validateGroupList));

  const channelIds = new Set(profile.channels.map(c => c.id));
  if (channelIds.size !== profile.channels.length) issues.push(err('channels.duplicate-id', 'Duplicate channel IDs'));
  const contactIds = new Set(profile.contacts.map(c => c.id));
  if (contactIds.size !== profile.contacts.length) issues.push(err('contacts.duplicate-id', 'Duplicate contact IDs'));
  if (new Set(profile.zones.map(z => z.id)).size !== profile.zones.length) issues.push(err('zones.duplicate-id', 'Duplicate zone IDs'));
  for (const z of profile.zones) for (const id of [...z.channelIds, ...(z.channelIdsB ?? [])]) {
    if (!channelIds.has(id)) issues.push(err('zone.bad-reference', `Zone ${z.name} refers to missing channel ${id}`));
  }
  const radioIdIds = new Set(profile.radioIds.map(r => r.id));
  if (radioIdIds.size !== profile.radioIds.length) issues.push(err('radio-ids.duplicate-id', 'Duplicate radio ID entries'));
  const groupListIds = new Set(profile.groupLists.map(g => g.id));
  if (groupListIds.size !== profile.groupLists.length) issues.push(err('group-lists.duplicate-id', 'Duplicate group list IDs'));
  for (const g of profile.groupLists) for (const id of g.contactIds) {
    if (!contactIds.has(id)) issues.push(err('group-list.bad-reference', `Group list ${g.name} refers to missing contact ${id}`));
  }
  if (profile.defaultRadioId !== undefined && !radioIdIds.has(profile.defaultRadioId)) issues.push(err('dmr.default-radio-id', 'The default radio ID refers to a missing radio ID entry'));
  for (const ch of profile.channels) {
    if (ch.contactId !== undefined && !contactIds.has(ch.contactId)) issues.push(err('dmr.contact', `${ch.name} refers to missing DMR contact`));
    if (ch.groupListId !== undefined && !groupListIds.has(ch.groupListId)) issues.push(err('dmr.group-list', `${ch.name} refers to a missing group list`));
    if (ch.radioId !== undefined && !radioIdIds.has(ch.radioId)) issues.push(err('dmr.radio-id-ref', `${ch.name} refers to a missing radio ID`));
  }
  const slots = profile.channels.filter(c => c.slot !== undefined).map(c => c.slot);
  if (new Set(slots).size !== slots.length) issues.push(err('channels.duplicate-slot', 'Two channels use the same device memory slot'));
  return issues;
}

export function canStage(profile: RadioProfile): boolean { return !validateProfile(profile).some(i => i.level === 'error'); }
/** This deliberately does NOT establish that a profile is safe to WRITE to a device. */
export function canWriteToPhysicalRadio(): false { return false; }
