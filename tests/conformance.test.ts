import { describe, expect, it } from 'vitest';
import { parseProfile, parseProfileJson } from '../src/domain/profileCodec';
import { validateProfile } from '../src/domain/validation';
import { conformanceCases } from './helpers/conformance';

const uniq = (xs: string[]) => [...new Set(xs)].sort();

describe('shared profile conformance corpus (also run by the Rust core)', () => {
  it('has a meaningful number of cases', () => expect(conformanceCases.length).toBeGreaterThanOrEqual(55));
  for (const c of conformanceCases) {
    it(c.name, () => {
      const parsed = c.raw !== undefined ? parseProfileJson(c.raw) : parseProfile(c.profile);
      expect(parsed.ok).toBe(c.expect.parse);
      if (!parsed.ok) {
        if (c.expect.parseCode) expect(parsed.issues.map(i => i.code)).toContain(c.expect.parseCode);
        return;
      }
      expect(parsed.migratedFrom).toBe(c.expect.migratedFrom);
      expect(parsed.value.schemaVersion).toBe(3);
      const issues = validateProfile(parsed.value);
      expect(uniq(issues.filter(i => i.level === 'error').map(i => i.code))).toEqual(uniq(c.expect.errors ?? []));
      expect(uniq(issues.filter(i => i.level === 'warning').map(i => i.code))).toEqual(uniq(c.expect.warnings ?? []));
    });
  }
});
