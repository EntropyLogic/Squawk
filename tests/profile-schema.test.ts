import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormatsModule from 'ajv-formats';
import fc from 'fast-check';
import { parseProfile, parseProfileJson } from '../src/domain/profileCodec';
import { NON_SCHEMA_RULES, validateProfile } from '../src/domain/validation';
import { DEMO_PROFILE } from '../src/domain/fixtures';
import { conformanceCases } from './helpers/conformance';

const addFormats = ((addFormatsModule as unknown as { default?: typeof addFormatsModule }).default ?? addFormatsModule);
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictNumbers: true, allowUnionTypes: true });
addFormats(ajv);
const schema = JSON.parse(readFileSync(join(process.cwd(), 'schemas', 'profile-v3.schema.json'), 'utf8'));
const schemaValid = ajv.compile(schema);

/** The contract documented in src/domain/profileCodec.ts. */
function assertEquivalent(input: unknown) {
  const parsed = parseProfile(input);
  const errors = parsed.ok ? validateProfile(parsed.value).filter(i => i.level === 'error').map(i => i.code) : null;
  const ajvOk = schemaValid(input);
  if (parsed.ok && errors!.length === 0) expect(ajvOk, `TS accepted but schema rejected: ${JSON.stringify(schemaValid.errors)}`).toBe(true);
  if (ajvOk) {
    expect(parsed.ok, 'schema accepted but TS parser rejected').toBe(true);
    expect(errors!.filter(c => !NON_SCHEMA_RULES.has(c)), 'schema accepted but TS raised schema-expressible errors').toEqual([]);
  }
}

describe('profile JSON Schema v3', () => {
  it('compiles under strict Draft 2020-12', () => expect(typeof schemaValid).toBe('function'));
  it('accepts the demo fixture and the shipped sample', () => {
    expect(schemaValid(DEMO_PROFILE)).toBe(true);
    expect(schemaValid(JSON.parse(readFileSync(join(process.cwd(), 'samples', 'demo-profile.json'), 'utf8')))).toBe(true);
  });
  it('agrees with the TypeScript parser + validator on every v2 conformance case', () => {
    let checked = 0;
    for (const c of conformanceCases) {
      const doc = c.raw !== undefined ? JSON.parse(c.raw) : c.profile;
      if (c.expect.migratedFrom !== undefined || [1, 2].includes((doc as { schemaVersion?: number })?.schemaVersion ?? 0)) continue; // older versions are migrated, not schema-checked
      assertEquivalent(doc); checked++;
    }
    expect(checked).toBeGreaterThan(45);
  });
});

// ---- property tests -------------------------------------------------------
// Each field is valid ~10x more often than invalid so that most generated
// profiles differ from a valid one in zero or one place; otherwise a missing
// schema rule hides behind unrelated errors.
const mostly = <T, U>(valid: fc.Arbitrary<T>, invalid: fc.Arbitrary<U>) => fc.oneof({ arbitrary: valid, weight: 12 }, { arbitrary: invalid, weight: 1 });
const idArb = mostly(fc.stringMatching(/^[A-Za-z0-9._:-]{1,12}$/), fc.constantFrom('', 'has space', 'x'.repeat(65), 'ünï'));
const nameArb = mostly(fc.stringMatching(/^[A-Za-z0-9 ]{0,8}[A-Za-z]$/), fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom('', ' ', '\t\n', 'x'.repeat(33), 'y'.repeat(71), '📻'.repeat(32))));
const toneArb = mostly(fc.constantFrom(67, 88.5, 100, 254.1), fc.constantFrom(99, 0, 300));
const dcsArb = mostly(fc.constantFrom(23, 754, 411), fc.constantFrom(24, 0, 999));
const squelchArb = fc.oneof(
  toneArb.map(hz => ({ type: 'ctcss', hz })),
  fc.tuple(dcsArb, fc.constantFrom('N', 'I')).map(([code, polarity]) => ({ type: 'dcs', code, polarity })),
);
const freqArb = mostly(
  fc.integer({ min: 1, max: 6_000_000_000 }).map(hz => hz / 1e6),
  fc.oneof(fc.double({ noNaN: true, min: -10, max: 7000 }), fc.constantFrom(0, 6000.000001, 146.5200001)),
);
const modeArb = fc.constantFrom('FM', 'NFM', 'WFM', 'AM', 'NAM', 'USB', 'LSB', 'CW', 'DV', 'DIG', 'DMR', 'M17');
const channelArb = fc.record({
  id: idArb, name: nameArb, rxMHz: freqArb,
  txMHz: fc.oneof({ arbitrary: fc.constant(null), weight: 3 }, { arbitrary: freqArb, weight: 1 }), mode: modeArb,
  source: fc.constantFrom('manual', 'import', 'agent-draft'),
  txSquelch: squelchArb,
  rxSquelch: squelchArb,
  scanSkip: fc.boolean(),
  slot: mostly(fc.integer({ min: 0, max: 99_999 }), fc.constantFrom(-1, 1.5, 100_000)),
  colorCode: mostly(fc.integer({ min: 0, max: 15 }), fc.constantFrom(-1, 16, 1.5)),
  timeSlot: fc.constantFrom(1, 2),
  contactId: idArb,
  groupListId: idArb,
  radioId: idArb,
  admit: mostly(fc.constantFrom('always', 'channel-free', 'color-code'), fc.constant('sometimes')),
}, { requiredKeys: ['id', 'name', 'rxMHz', 'txMHz', 'mode', 'source'] });
const contactArb = fc.oneof(
  fc.record({ id: idArb, name: nameArb, dmrId: mostly(fc.integer({ min: 1, max: 16_777_215 }), fc.constantFrom(1.5, 0, -9, 16_777_216)), kind: fc.constantFrom('group', 'private') }),
  fc.record({ id: idArb, name: nameArb, dmrId: mostly(fc.constant(16_777_215), fc.constantFrom(9, 0)), kind: fc.constant('all-call') }),
);
const zoneArb = fc.record({ id: idArb, name: nameArb, channelIds: fc.array(idArb, { maxLength: 4 }), channelIdsB: fc.array(idArb, { maxLength: 2 }) }, { requiredKeys: ['id', 'name', 'channelIds'] });
const profileArb = fc.record({
  schemaVersion: fc.constant(3), id: idArb, name: nameArb,
  revision: mostly(fc.integer({ min: 1, max: 50 }), fc.constantFrom(0, -1, 1.5)),
  targetRadioModel: mostly(fc.oneof(fc.constant(null), fc.string({ maxLength: 10 })), fc.constant('m'.repeat(121))),
  channels: fc.array(channelArb, { maxLength: 4 }),
  contacts: fc.array(contactArb, { maxLength: 3 }),
  zones: fc.array(zoneArb, { maxLength: 2 }),
  radioIds: fc.array(fc.record({ id: idArb, name: nameArb, dmrId: mostly(fc.integer({ min: 1, max: 16_777_215 }), fc.constantFrom(0, 1.5, 16_777_216)) }), { maxLength: 2 }),
  groupLists: fc.array(fc.record({ id: idArb, name: nameArb, contactIds: fc.array(idArb, { maxLength: 3 }) }), { maxLength: 2 }),
  updatedAt: mostly(fc.constantFrom('2026-11-19T00:00:00Z', '2026-11-19T00:00:00.123+05:30', '2024-02-29T23:59:59z'),
    fc.constantFrom('2026-02-29T00:00:00Z', '2026-11-19 00:00:00Z', '2026-11-19T00:00:00', '2026-13-01T00:00:00Z', '2026-11-19T24:00:00Z', '2026-11-19T00:00:00+05', 'yesterday')),
});

describe('profile property tests (fast-check)', () => {
  it('schema validity matches parser+validator on generated near-valid profiles', () => {
    fc.assert(fc.property(profileArb, p => { assertEquivalent(p); }), { numRuns: 3000 });
  });
  it('schema validity matches after random structural damage (extra/missing/wrong-typed keys)', () => {
    const damaged = fc.tuple(profileArb, fc.constantFrom('drop', 'extra', 'retype'), fc.nat(), fc.jsonValue()).map(([p, op, n, junk]) => {
      const copy: Record<string, unknown> = structuredClone(p);
      const target: Record<string, unknown> = (copy.channels as Record<string, unknown>[])[0] ?? copy;
      const keys = Object.keys(target);
      const key = keys[n % keys.length];
      if (op === 'drop') delete target[key];
      if (op === 'extra') target[`x${n % 7}`] = junk;
      if (op === 'retype') target[key] = junk;
      return copy;
    });
    fc.assert(fc.property(damaged, p => { assertEquivalent(p); }), { numRuns: 2000 });
  });
  it('never throws on arbitrary input and never returns the caller object', () => {
    fc.assert(fc.property(fc.anything({ withNullPrototype: true, withObjectString: true }), x => {
      const r = parseProfile(x);
      if (r.ok) expect(r.value).not.toBe(x);
    }), { numRuns: 2000 });
  });
  it('accepted profiles round-trip through JSON without losing or adding data', () => {
    fc.assert(fc.property(profileArb, p => {
      const r = parseProfileJson(JSON.stringify(p));
      if (r.ok) expect(r.value).toEqual(JSON.parse(JSON.stringify(p)));
    }), { numRuns: 1500 });
  });
  it('rejects oversized and malformed JSON text without throwing', () => {
    expect(parseProfileJson('{', 10).ok).toBe(false);
    expect(parseProfileJson('x'.repeat(11), 10).ok).toBe(false);
    expect(parseProfileJson('{"schemaVersion":3,"channels":' + '['.repeat(5000) + ']'.repeat(5000) + '}').ok).toBe(false);
  });
});
