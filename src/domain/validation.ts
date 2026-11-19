import type { Channel, RadioProfile, ValidationIssue } from './types';
const knownModes = new Set(['FM','NFM','AM','DMR','M17']);
export function validateChannel(ch: Channel): ValidationIssue[] {
  const errors: ValidationIssue[] = [];
  if (!ch.name.trim() || ch.name.length > 32) errors.push({ code: 'channel.name', detail: 'Channel name must be 1–32 characters', level: 'error' });
  if (!knownModes.has(ch.mode)) errors.push({ code: 'channel.mode', detail: 'Unsupported channel mode', level: 'error' });
  if (!Number.isFinite(ch.rxMHz) || ch.rxMHz <= 0 || ch.rxMHz > 6000) errors.push({ code: 'channel.rx', detail: 'Invalid receive frequency', level: 'error' });
  if (ch.txMHz !== null && (!Number.isFinite(ch.txMHz) || ch.txMHz <= 0 || ch.txMHz > 6000)) errors.push({ code: 'channel.tx', detail: 'Invalid transmit frequency', level: 'error' });
  if (ch.txMHz !== null) errors.push({ code: 'channel.tx-review', detail: 'Transmit capability requires regional/license and device-specific authorization checks before writing', level: 'warning' });
  if (ch.mode === 'DMR') {
    if (typeof ch.colorCode !== 'number' || !Number.isInteger(ch.colorCode) || ch.colorCode < 0 || ch.colorCode > 15) errors.push({ code: 'dmr.color-code', detail: 'DMR color code must be 0–15', level: 'error' });
    if (ch.timeSlot !== 1 && ch.timeSlot !== 2) errors.push({ code: 'dmr.time-slot', detail: 'DMR time slot must be 1 or 2', level: 'error' });
  }
  return errors;
}
export function validateProfile(profile: RadioProfile): ValidationIssue[] {
  const issues = profile.channels.flatMap(validateChannel);
  const ids = profile.channels.map(c => c.id);
  if (new Set(ids).size !== ids.length) issues.push({ code: 'channels.duplicate-id', detail: 'Duplicate channel IDs', level: 'error' });
  const zoneIds = profile.zones.map(z => z.id);
  if (new Set(zoneIds).size !== zoneIds.length) issues.push({ code: 'zones.duplicate-id', detail: 'Duplicate zone IDs', level: 'error' });
  for (const z of profile.zones) for (const id of z.channelIds) {
    if (!ids.includes(id)) issues.push({ code: 'zone.bad-reference', detail: `Zone ${z.name} refers to missing channel ${id}`, level: 'error' });
  }
  for (const ch of profile.channels.filter(c => c.mode === 'DMR' && c.contactId)) {
    if (!profile.contacts.find(c => c.id === ch.contactId)) issues.push({ code: 'dmr.contact', detail: `${ch.name} refers to missing DMR contact`, level: 'error' });
  }
  if (profile.schemaVersion !== 1) issues.push({ code: 'schema.version', detail: 'Unsupported profile version', level: 'error' });
  return issues;
}
export function canStage(profile: RadioProfile): boolean { return !validateProfile(profile).some(i => i.level === 'error'); }
/** This deliberately does NOT establish that a profile is safe to WRITE to a device. */
export function canWriteToPhysicalRadio(): false { return false; }
