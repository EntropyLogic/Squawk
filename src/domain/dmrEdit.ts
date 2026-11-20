/**
 * Pure DMR editing operations on a profile (schema v3). Every operation returns a new
 * profile with the revision bumped, or throws `DmrEditError` with a user-facing reason.
 * Removing something that is still referenced is refused (never silently cascaded),
 * so a codeplug can never gain dangling references. The Rust core re-validates all of it.
 */
import type { Admit, Channel, Contact, ContactKind, GroupList, RadioIdEntry, RadioProfile, Zone } from './types';
import { DMR_ALL_CALL } from './validation';

export class DmrEditError extends Error {}

export type EntityKind = 'radioId' | 'contact' | 'groupList' | 'channel' | 'zone';
export type ZoneSide = 'A' | 'B';

const newId = (prefix: string) => `sq-${prefix}-${Math.random().toString(36).slice(2, 10)}`;
const bump = (p: RadioProfile, patch: Partial<RadioProfile>): RadioProfile => ({ ...p, ...patch, revision: p.revision + 1, updatedAt: new Date().toISOString() });
const clean = <T extends object>(o: T): T => {
  const out = { ...o };
  for (const k of Object.keys(out) as (keyof T)[]) if (out[k] === undefined) delete out[k];
  return out;
};

function checkName(name: string, max: number, what: string): string {
  const n = name.trim();
  if (!n) throw new DmrEditError(`Enter a ${what} name.`);
  if (n.length > max) throw new DmrEditError(`${what[0].toUpperCase()}${what.slice(1)} names are at most ${max} characters.`);
  return n;
}
function checkDmrId(v: number): number {
  if (!Number.isInteger(v) || v < 1 || v > DMR_ALL_CALL) throw new DmrEditError(`DMR IDs are whole numbers from 1 to ${DMR_ALL_CALL}.`);
  return v;
}

/** Human-readable list of everything that refers to an entity. */
export function referencesTo(p: RadioProfile, kind: EntityKind, id: string): string[] {
  const out: string[] = [];
  if (kind === 'radioId') {
    if (p.defaultRadioId === id) out.push('the profile default radio ID');
    for (const c of p.channels) if (c.radioId === id) out.push(`channel ${c.name}`);
  } else if (kind === 'contact') {
    for (const c of p.channels) if (c.contactId === id) out.push(`channel ${c.name}`);
    for (const g of p.groupLists) if (g.contactIds.includes(id)) out.push(`group list ${g.name}`);
  } else if (kind === 'groupList') {
    for (const c of p.channels) if (c.groupListId === id) out.push(`channel ${c.name}`);
  } else if (kind === 'channel') {
    for (const z of p.zones) if (z.channelIds.includes(id) || z.channelIdsB?.includes(id)) out.push(`zone ${z.name}`);
  }
  return out;
}

function refuseIfReferenced(p: RadioProfile, kind: EntityKind, id: string, label: string) {
  const refs = referencesTo(p, kind, id);
  if (refs.length) throw new DmrEditError(`${label} is still used by ${refs.slice(0, 3).join(', ')}${refs.length > 3 ? ` and ${refs.length - 3} more` : ''}. Change those first.`);
}

// ---- radio IDs ------------------------------------------------------------------------------
export function addRadioId(p: RadioProfile, name: string, dmrId: number): RadioProfile {
  const entry: RadioIdEntry = { id: newId('rid'), name: checkName(name, 64, 'radio ID'), dmrId: checkDmrId(dmrId) };
  return bump(p, { radioIds: [...p.radioIds, entry], defaultRadioId: p.defaultRadioId ?? entry.id });
}
export function updateRadioId(p: RadioProfile, id: string, patch: Partial<Pick<RadioIdEntry, 'name' | 'dmrId'>>): RadioProfile {
  return bump(p, { radioIds: p.radioIds.map(r => r.id !== id ? r : {
    ...r, ...(patch.name !== undefined ? { name: checkName(patch.name, 64, 'radio ID') } : {}), ...(patch.dmrId !== undefined ? { dmrId: checkDmrId(patch.dmrId) } : {}),
  }) });
}
export function setDefaultRadioId(p: RadioProfile, id: string): RadioProfile {
  if (!p.radioIds.some(r => r.id === id)) throw new DmrEditError('Choose one of the profile radio IDs.');
  return bump(p, { defaultRadioId: id });
}
export function removeRadioId(p: RadioProfile, id: string): RadioProfile {
  const r = p.radioIds.find(x => x.id === id);
  if (!r) return p;
  refuseIfReferenced(p, 'radioId', id, `Radio ID ${r.name}`);
  return bump(p, { radioIds: p.radioIds.filter(x => x.id !== id) });
}

// ---- contacts --------------------------------------------------------------------------------
export function addContact(p: RadioProfile, name: string, dmrId: number, kind: ContactKind): RadioProfile {
  const contact: Contact = { id: newId('k'), name: checkName(name, 64, 'contact'), dmrId: kind === 'all-call' ? DMR_ALL_CALL : checkDmrId(dmrId), kind };
  return bump(p, { contacts: [...p.contacts, contact] });
}
export function updateContact(p: RadioProfile, id: string, patch: Partial<Pick<Contact, 'name' | 'dmrId' | 'kind'>>): RadioProfile {
  return bump(p, { contacts: p.contacts.map(c => {
    if (c.id !== id) return c;
    const next: Contact = { ...c };
    if (patch.name !== undefined) next.name = checkName(patch.name, 64, 'contact');
    if (patch.kind !== undefined) next.kind = patch.kind;
    if (patch.dmrId !== undefined) next.dmrId = checkDmrId(patch.dmrId);
    if (next.kind === 'all-call') next.dmrId = DMR_ALL_CALL; // the reserved all-call ID; never anything else
    return next;
  }) });
}
export function removeContact(p: RadioProfile, id: string): RadioProfile {
  const c = p.contacts.find(x => x.id === id);
  if (!c) return p;
  refuseIfReferenced(p, 'contact', id, `Contact ${c.name}`);
  return bump(p, { contacts: p.contacts.filter(x => x.id !== id) });
}

// ---- group lists -----------------------------------------------------------------------------
export function addGroupList(p: RadioProfile, name: string): RadioProfile {
  const g: GroupList = { id: newId('gl'), name: checkName(name, 70, 'group list'), contactIds: [] };
  return bump(p, { groupLists: [...p.groupLists, g] });
}
export function renameGroupList(p: RadioProfile, id: string, name: string): RadioProfile {
  const n = checkName(name, 70, 'group list');
  return bump(p, { groupLists: p.groupLists.map(g => g.id === id ? { ...g, name: n } : g) });
}
export function toggleGroupMember(p: RadioProfile, id: string, contactId: string): RadioProfile {
  if (!p.contacts.some(c => c.id === contactId)) throw new DmrEditError('That contact does not exist.');
  return bump(p, { groupLists: p.groupLists.map(g => g.id !== id ? g : {
    ...g, contactIds: g.contactIds.includes(contactId) ? g.contactIds.filter(x => x !== contactId) : [...g.contactIds, contactId],
  }) });
}
export function removeGroupList(p: RadioProfile, id: string): RadioProfile {
  const g = p.groupLists.find(x => x.id === id);
  if (!g) return p;
  refuseIfReferenced(p, 'groupList', id, `Group list ${g.name}`);
  return bump(p, { groupLists: p.groupLists.filter(x => x.id !== id) });
}

// ---- DMR channel settings --------------------------------------------------------------------
export interface DmrChannelPatch { colorCode?: number; timeSlot?: 1 | 2; contactId?: string | null; groupListId?: string | null; radioId?: string | null; admit?: Admit | null }
/** Edits the DMR settings of a channel. TX frequency is never touched here. `null` clears a reference. */
export function updateDmrChannel(p: RadioProfile, id: string, patch: DmrChannelPatch): RadioProfile {
  if (patch.colorCode !== undefined && (!Number.isInteger(patch.colorCode) || patch.colorCode < 0 || patch.colorCode > 15)) throw new DmrEditError('Color codes are 0 to 15.');
  if (patch.timeSlot !== undefined && patch.timeSlot !== 1 && patch.timeSlot !== 2) throw new DmrEditError('Time slot is 1 or 2.');
  if (patch.contactId && !p.contacts.some(c => c.id === patch.contactId)) throw new DmrEditError('That contact does not exist.');
  if (patch.groupListId && !p.groupLists.some(g => g.id === patch.groupListId)) throw new DmrEditError('That group list does not exist.');
  if (patch.radioId && !p.radioIds.some(r => r.id === patch.radioId)) throw new DmrEditError('That radio ID does not exist.');
  return bump(p, { channels: p.channels.map(c => {
    if (c.id !== id) return c;
    if (c.mode !== 'DMR') throw new DmrEditError(`${c.name} is not a DMR channel.`);
    const next: Channel = { ...c };
    if (patch.colorCode !== undefined) next.colorCode = patch.colorCode;
    if (patch.timeSlot !== undefined) next.timeSlot = patch.timeSlot;
    for (const k of ['contactId', 'groupListId', 'radioId', 'admit'] as const) {
      if (patch[k] === undefined) continue;
      if (patch[k] === null) delete next[k]; else (next as unknown as Record<string, unknown>)[k] = patch[k];
    }
    return clean(next);
  }) });
}
/** Making a channel receive-only is always allowed; adding a TX frequency is not done here. */
export function makeReceiveOnly(p: RadioProfile, id: string): RadioProfile {
  return bump(p, { channels: p.channels.map(c => c.id === id ? { ...c, txMHz: null } : c) });
}

// ---- zones -----------------------------------------------------------------------------------
export function addZone(p: RadioProfile, name: string): RadioProfile {
  const z: Zone = { id: newId('z'), name: checkName(name, 70, 'zone'), channelIds: [] };
  return bump(p, { zones: [...p.zones, z] });
}
export function renameZone(p: RadioProfile, id: string, name: string): RadioProfile {
  const n = checkName(name, 70, 'zone');
  return bump(p, { zones: p.zones.map(z => z.id === id ? { ...z, name: n } : z) });
}
export function addZoneMember(p: RadioProfile, id: string, side: ZoneSide, channelId: string): RadioProfile {
  if (!p.channels.some(c => c.id === channelId)) throw new DmrEditError('That channel does not exist.');
  return bump(p, { zones: p.zones.map(z => {
    if (z.id !== id) return z;
    const list = side === 'A' ? z.channelIds : z.channelIdsB ?? [];
    if (list.includes(channelId)) throw new DmrEditError('That channel is already in this list.');
    return side === 'A' ? { ...z, channelIds: [...list, channelId] } : { ...z, channelIdsB: [...list, channelId] };
  }) });
}
/** Removing the last B member drops the B list: radios treat an empty B list as none. */
export function removeZoneMember(p: RadioProfile, id: string, side: ZoneSide, channelId: string): RadioProfile {
  return bump(p, { zones: p.zones.map(z => {
    if (z.id !== id) return z;
    if (side === 'A') return { ...z, channelIds: z.channelIds.filter(x => x !== channelId) };
    const b = (z.channelIdsB ?? []).filter(x => x !== channelId);
    const { channelIdsB: _drop, ...rest } = z;
    return b.length ? { ...rest, channelIdsB: b } : rest;
  }) });
}
export function removeZone(p: RadioProfile, id: string): RadioProfile {
  return bump(p, { zones: p.zones.filter(z => z.id !== id) });
}

// ---- search ----------------------------------------------------------------------------------
/** Case-insensitive match on name or DMR ID. */
export function matches(query: string, ...fields: (string | number | undefined)[]): boolean {
  const q = query.trim().toLowerCase();
  return !q || fields.some(f => f !== undefined && String(f).toLowerCase().includes(q));
}
