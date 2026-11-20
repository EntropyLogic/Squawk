// Generates tests/fixtures/profiles/conformance.json (profile schema v3 + v1/v2 migration).
// Usage: node tests/fixtures/profiles/generate-conformance.mjs
// The output is the shared contract for src/domain (TS) and src-tauri/src/profile.rs (Rust).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const sample = JSON.parse(readFileSync(join(root, 'samples', 'demo-profile.json'), 'utf8'));
const base = {
  schemaVersion: 3, id: 'conf-base', name: 'Conformance base', revision: 3, targetRadioModel: null,
  channels: [
    { id: 'c1', name: 'RX simplex', rxMHz: 146.52, txMHz: null, mode: 'FM', source: 'manual', slot: 0 },
    { id: 'c2', name: 'DMR RX', rxMHz: 441, txMHz: null, mode: 'DMR', colorCode: 1, timeSlot: 2, contactId: 'k1', groupListId: 'g1', radioId: 'r1', admit: 'color-code', source: 'import', slot: 1 },
    { id: 'c3', name: 'Tone RX', rxMHz: 147.03, txMHz: null, mode: 'NFM', rxSquelch: { type: 'ctcss', hz: 100 }, scanSkip: true, source: 'manual' },
    { id: 'c4', name: 'DCS RX', rxMHz: 462.5625, txMHz: null, mode: 'NFM', rxSquelch: { type: 'dcs', code: 23, polarity: 'I' }, source: 'import' },
    { id: 'c5', name: 'Broadcast', rxMHz: 98.1, txMHz: null, mode: 'WFM', source: 'manual' },
  ],
  contacts: [{ id: 'k1', name: 'Talkgroup 9', dmrId: 9, kind: 'group' }, { id: 'k9', name: 'All call', dmrId: 16777215, kind: 'all-call' }],
  zones: [{ id: 'z1', name: 'Zone A', channelIds: ['c1', 'c2'], channelIdsB: ['c3'] }],
  radioIds: [{ id: 'r1', name: 'SQUAWK', dmrId: 1234567 }],
  defaultRadioId: 'r1',
  groupLists: [{ id: 'g1', name: 'Local', contactIds: ['k1', 'k9'] }],
  updatedAt: '2026-11-19T00:00:00.000Z',
};
const v2base = (() => { const p = structuredClone(base); p.schemaVersion = 2; delete p.radioIds; delete p.groupLists; delete p.defaultRadioId;
  p.contacts = p.contacts.filter(c => c.kind !== 'all-call'); delete p.zones[0].channelIdsB;
  for (const c of p.channels) { delete c.groupListId; delete c.radioId; delete c.admit; } return p; })();
const v1base = {
  schemaVersion: 1, id: 'legacy', name: 'Legacy v1', revision: 2, targetRadioModel: null,
  channels: [{ id: 'a', name: 'Tone', rxMHz: 147.03, txMHz: null, mode: 'NFM', toneHz: 100, source: 'manual' }],
  contacts: [], zones: [], updatedAt: '2026-11-19T00:00:00Z',
};
const clone = (x) => structuredClone(x);
const m = (fn, from = base) => { const p = clone(from); fn(p); return p; };
const cases = [
  // ---- valid -------------------------------------------------------------
  { name: 'valid base profile (v3)', expect: { parse: true, errors: [] }, profile: clone(base) },
  { name: 'valid shipped sample', expect: { parse: true, errors: [] }, profile: sample },
  { name: 'valid manual TX channel only warns', expect: { parse: true, errors: [], warnings: ['channel.tx-review'] }, profile: m(p => { p.channels[0].txMHz = 146.52; }) },
  { name: 'valid repeater pair with tone and TSQL', expect: { parse: true, errors: [], warnings: ['channel.tx-review'] }, profile: m(p => { Object.assign(p.channels[0], { txMHz: 146.0, txSquelch: { type: 'ctcss', hz: 88.5 }, rxSquelch: { type: 'ctcss', hz: 88.5 } }); }) },
  { name: 'valid 32 code point emoji name', expect: { parse: true, errors: [] }, profile: m(p => { p.channels[0].name = '📻'.repeat(32); }) },
  { name: 'valid boundary DMR IDs', expect: { parse: true, errors: [] }, profile: m(p => { p.contacts.push({ id: 'k2', name: 'Max', dmrId: 16777215, kind: 'private' }, { id: 'k3', name: 'Min', dmrId: 1, kind: 'private' }); }) },
  { name: 'valid boundary slots', expect: { parse: true, errors: [] }, profile: m(p => { p.channels[2].slot = 99999; }) },
  { name: 'transmit squelch on receive-only channel only warns', expect: { parse: true, errors: [], warnings: ['squelch.tx-on-rx-only'] }, profile: m(p => { p.channels[0].txSquelch = { type: 'ctcss', hz: 67 }; }) },
  { name: 'valid empty DMR collections', expect: { parse: true, errors: [] }, profile: m(p => { p.radioIds = []; p.groupLists = []; delete p.defaultRadioId; delete p.channels[1].groupListId; delete p.channels[1].radioId; }) },
  // ---- v2 / v1 migration ------------------------------------------------------
  { name: 'v2 document migrates (gains empty DMR collections)', expect: { parse: true, migratedFrom: 2, errors: [] }, profile: clone(v2base) },
  { name: 'v2 document cannot use v3 fields', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[1].groupListId = 'g1'; }, v2base) },
  { name: 'v2 document cannot use radioIds', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.radioIds = []; }, v2base) },
  { name: 'v2 document cannot use all-call', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.contacts.push({ id: 'k9', name: 'All', dmrId: 16777215, kind: 'all-call' }); }, v2base) },
  { name: 'v1 document migrates (toneHz -> txSquelch)', expect: { parse: true, migratedFrom: 1, errors: [], warnings: ['squelch.tx-on-rx-only'] }, profile: clone(v1base) },
  { name: 'v1 non-standard tone migrates then fails', expect: { parse: true, migratedFrom: 1, errors: ['squelch.ctcss'], warnings: ['squelch.tx-on-rx-only'] }, profile: m(p => { p.channels[0].toneHz = 99; }, v1base) },
  { name: 'v1 document cannot use v2 modes', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[0].mode = 'WFM'; }, v1base) },
  { name: 'v1 document cannot use v2 fields', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[0].slot = 1; }, v1base) },
  { name: 'v3 document cannot use v1 toneHz', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[0].toneHz = 100; }) },
  { name: 'v3 document requires radioIds', expect: { parse: false, parseCode: 'parse.missing-field' }, profile: m(p => { delete p.radioIds; }) },
  { name: 'v3 document requires groupLists', expect: { parse: false, parseCode: 'parse.missing-field' }, profile: m(p => { delete p.groupLists; }) },
  { name: 'unknown admit criteria', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[1].admit = 'whenever'; }) },
  { name: 'unknown radio ID field', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.radioIds[0].callsign = 'X'; }) },
  { name: 'group list contacts not an array', expect: { parse: false, parseCode: 'parse.type' }, profile: m(p => { p.groupLists[0].contactIds = 'k1'; }) },
  // ---- shape (parse) failures ------------------------------------------------
  { name: 'missing txMHz (receive-only must be explicit null)', expect: { parse: false, parseCode: 'parse.missing-field' }, profile: m(p => { delete p.channels[0].txMHz; }) },
  { name: 'missing targetRadioModel', expect: { parse: false, parseCode: 'parse.missing-field' }, profile: m(p => { delete p.targetRadioModel; }) },
  { name: 'unknown channel field', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[0].power = 'high'; }) },
  { name: 'prototype key smuggling', expect: { parse: false, parseCode: 'parse.unknown-field' }, raw: '{"__proto__":{"admin":true},"schemaVersion":2,"id":"x","name":"x","revision":1,"targetRadioModel":null,"channels":[],"contacts":[],"zones":[],"updatedAt":"2026-11-19T00:00:00Z"}' },
  { name: 'future schema version', expect: { parse: false, parseCode: 'schema.version' }, profile: m(p => { p.schemaVersion = 4; }) },
  { name: 'txMHz as string', expect: { parse: false, parseCode: 'parse.type' }, profile: m(p => { p.channels[0].txMHz = '146.52'; }) },
  { name: 'squelch null is not absence', expect: { parse: false, parseCode: 'parse.type' }, profile: m(p => { p.channels[0].rxSquelch = null; }) },
  { name: 'squelch unknown type', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[0].rxSquelch = { type: 'tone', hz: 100 }; }) },
  { name: 'squelch extra field', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[0].rxSquelch = { type: 'ctcss', hz: 100, code: 23 }; }) },
  { name: 'DCS squelch extra field', expect: { parse: false, parseCode: 'parse.unknown-field' }, profile: m(p => { p.channels[3].rxSquelch = { type: 'dcs', code: 23, polarity: 'N', hz: 100 }; }) },
  { name: 'DCS polarity R (CHIRP spelling) rejected', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[0].rxSquelch = { type: 'dcs', code: 23, polarity: 'R' }; }) },
  { name: 'scanSkip as string', expect: { parse: false, parseCode: 'parse.type' }, profile: m(p => { p.channels[0].scanSkip = 'yes'; }) },
  { name: 'channels not an array', expect: { parse: false, parseCode: 'parse.type' }, profile: m(p => { p.channels = {}; }) },
  { name: 'top-level array', expect: { parse: false, parseCode: 'parse.type' }, profile: [] },
  { name: 'top-level string', expect: { parse: false, parseCode: 'parse.type' }, profile: 'squawk' },
  { name: 'unknown mode', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[0].mode = 'SSB'; }) },
  { name: 'time slot 3', expect: { parse: false, parseCode: 'parse.enum' }, profile: m(p => { p.channels[1].timeSlot = 3; }) },
  // ---- semantic errors ---------------------------------------------------------
  { name: 'assistant draft with TX', expect: { parse: true, errors: ['channel.agent-tx'], warnings: ['channel.tx-review'] }, profile: m(p => { p.channels[0].source = 'agent-draft'; p.channels[0].txMHz = 146.52; }) },
  { name: 'DMR channel missing color code and slot', expect: { parse: true, errors: ['dmr.color-code', 'dmr.time-slot'] }, profile: m(p => { delete p.channels[1].colorCode; delete p.channels[1].timeSlot; }) },
  { name: 'color code 16', expect: { parse: true, errors: ['dmr.color-code'] }, profile: m(p => { p.channels[1].colorCode = 16; }) },
  { name: 'DMR ID zero', expect: { parse: true, errors: ['dmr.contact-id'] }, profile: m(p => { p.contacts[0].dmrId = 0; }) },
  { name: 'DMR ID above 24 bits', expect: { parse: true, errors: ['dmr.contact-id'] }, profile: m(p => { p.contacts[0].dmrId = 16777216; }) },
  { name: 'DMR ID fractional', expect: { parse: true, errors: ['dmr.contact-id'] }, profile: m(p => { p.contacts[0].dmrId = 9.5; }) },
  { name: 'DMR ID negative', expect: { parse: true, errors: ['dmr.contact-id'] }, profile: m(p => { p.contacts[0].dmrId = -9; }) },
  { name: 'non-standard CTCSS tone', expect: { parse: true, errors: ['squelch.ctcss'] }, profile: m(p => { p.channels[2].rxSquelch = { type: 'ctcss', hz: 101 }; }) },
  { name: 'non-standard DCS code', expect: { parse: true, errors: ['squelch.dcs'] }, profile: m(p => { p.channels[3].rxSquelch = { type: 'dcs', code: 24, polarity: 'N' }; }) },
  { name: 'negative slot', expect: { parse: true, errors: ['channel.slot'] }, profile: m(p => { p.channels[0].slot = -1; }) },
  { name: 'fractional slot', expect: { parse: true, errors: ['channel.slot'] }, profile: m(p => { p.channels[0].slot = 1.5; }) },
  { name: 'slot too large', expect: { parse: true, errors: ['channel.slot'] }, profile: m(p => { p.channels[0].slot = 100000; }) },
  { name: 'two channels share a slot', expect: { parse: true, errors: ['channels.duplicate-slot'] }, profile: m(p => { p.channels[1].slot = 0; }) },
  { name: 'zone references missing channel', expect: { parse: true, errors: ['zone.bad-reference'] }, profile: m(p => { p.zones[0].channelIds.push('nope'); }) },
  { name: 'zone lists channel twice', expect: { parse: true, errors: ['zone.duplicate-channel'] }, profile: m(p => { p.zones[0].channelIds.push('c1'); }) },
  { name: 'dangling contact reference', expect: { parse: true, errors: ['dmr.contact'] }, profile: m(p => { p.channels[1].contactId = 'k404'; }) },
  { name: 'receive frequency zero', expect: { parse: true, errors: ['channel.rx'] }, profile: m(p => { p.channels[0].rxMHz = 0; }) },
  { name: 'receive frequency above 6 GHz', expect: { parse: true, errors: ['channel.rx'] }, profile: m(p => { p.channels[0].rxMHz = 6000.1; }) },
  { name: 'transmit frequency negative', expect: { parse: true, errors: ['channel.tx'], warnings: ['channel.tx-review'] }, profile: m(p => { p.channels[0].txMHz = -1; }) },
  { name: 'sub-hertz receive precision', expect: { parse: true, errors: ['channel.precision'] }, profile: m(p => { p.channels[0].rxMHz = 146.5200001; }) },
  { name: 'id with spaces', expect: { parse: true, errors: ['id.format', 'zone.bad-reference'] }, profile: m(p => { p.channels[0].id = 'has space'; }) },
  { name: 'duplicate channel ids', expect: { parse: true, errors: ['channels.duplicate-id', 'zone.bad-reference'] }, profile: m(p => { p.channels[2].id = 'c1'; }) },
  { name: 'duplicate contact ids', expect: { parse: true, errors: ['contacts.duplicate-id'] }, profile: m(p => { p.contacts.push({ id: 'k1', name: 'Dup', dmrId: 91, kind: 'group' }); }) },
  { name: 'duplicate zone ids', expect: { parse: true, errors: ['zones.duplicate-id'] }, profile: m(p => { p.zones.push({ id: 'z1', name: 'Zone B', channelIds: [] }); }) },
  { name: '33 code point channel name', expect: { parse: true, errors: ['channel.name'] }, profile: m(p => { p.channels[0].name = '📻'.repeat(33); }) },
  { name: 'whitespace-only channel name', expect: { parse: true, errors: ['channel.name'] }, profile: m(p => { p.channels[0].name = '   '; }) },
  { name: 'whitespace-only zone name', expect: { parse: true, errors: ['zone.name'] }, profile: m(p => { p.zones[0].name = '\t'; }) },
  { name: 'empty contact name', expect: { parse: true, errors: ['contact.name'] }, profile: m(p => { p.contacts[0].name = ''; }) },
  { name: 'revision zero', expect: { parse: true, errors: ['profile.revision'] }, profile: m(p => { p.revision = 0; }) },
  { name: 'updatedAt not a date-time', expect: { parse: true, errors: ['profile.updated-at'] }, profile: m(p => { p.updatedAt = 'yesterday'; }) },
  { name: 'profile name too long', expect: { parse: true, errors: ['profile.name'] }, profile: m(p => { p.name = 'x'.repeat(71); }) },
  // ---- DMR (v3) -------------------------------------------------------------------
  { name: 'all-call with wrong DMR ID', expect: { parse: true, errors: ['dmr.all-call'] }, profile: m(p => { p.contacts[1].dmrId = 9; }) },
  { name: 'radio ID zero', expect: { parse: true, errors: ['dmr.radio-id'] }, profile: m(p => { p.radioIds[0].dmrId = 0; }) },
  { name: 'radio ID above 24 bits', expect: { parse: true, errors: ['dmr.radio-id'] }, profile: m(p => { p.radioIds[0].dmrId = 16777216; }) },
  { name: 'radio ID without a name', expect: { parse: true, errors: ['radio-id.name'] }, profile: m(p => { p.radioIds[0].name = ' '; }) },
  { name: 'duplicate radio ID entries', expect: { parse: true, errors: ['radio-ids.duplicate-id'] }, profile: m(p => { p.radioIds.push({ id: 'r1', name: 'Other', dmrId: 7654321 }); }) },
  { name: 'default radio ID dangling', expect: { parse: true, errors: ['dmr.default-radio-id'] }, profile: m(p => { p.defaultRadioId = 'r404'; }) },
  { name: 'channel radio ID dangling', expect: { parse: true, errors: ['dmr.radio-id-ref'] }, profile: m(p => { p.channels[1].radioId = 'r404'; }) },
  { name: 'channel group list dangling', expect: { parse: true, errors: ['dmr.group-list'] }, profile: m(p => { p.channels[1].groupListId = 'g404'; }) },
  { name: 'group list refers to missing contact', expect: { parse: true, errors: ['group-list.bad-reference'] }, profile: m(p => { p.groupLists[0].contactIds.push('k404'); }) },
  { name: 'group list lists a contact twice', expect: { parse: true, errors: ['group-list.duplicate-contact'] }, profile: m(p => { p.groupLists[0].contactIds.push('k1'); }) },
  { name: 'duplicate group list ids', expect: { parse: true, errors: ['group-lists.duplicate-id'] }, profile: m(p => { p.groupLists.push({ id: 'g1', name: 'Other', contactIds: [] }); }) },
  { name: 'group list without a name', expect: { parse: true, errors: ['group-list.name'] }, profile: m(p => { p.groupLists[0].name = ''; }) },
  { name: 'zone list B refers to missing channel', expect: { parse: true, errors: ['zone.bad-reference'] }, profile: m(p => { p.zones[0].channelIdsB.push('nope'); }) },
  { name: 'zone list B lists a channel twice', expect: { parse: true, errors: ['zone.duplicate-channel'] }, profile: m(p => { p.zones[0].channelIdsB.push('c3'); }) },
];
writeFileSync(join(here, 'conformance.json'), JSON.stringify({
  $comment: 'GENERATED by generate-conformance.mjs; edit the generator, not this file. Shared conformance corpus for the TypeScript parser/validator (tests/conformance.test.ts) and the Rust core (src-tauri/src/profile.rs tests). "errors"/"warnings" are exact sets of rule codes. "raw" cases are parsed from the literal JSON text. parseCode is the TypeScript parser issue code; Rust only asserts the parse fails (and schema.version). migratedFrom: 1 means a v1 document upgraded on read.',
  cases,
}, null, 2) + '\n');
console.log(`wrote ${cases.length} cases`);
