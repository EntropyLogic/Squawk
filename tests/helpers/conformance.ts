import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type ConformanceCase = {
  name: string;
  expect: { parse: boolean; parseCode?: string; migratedFrom?: 1 | 2; errors?: string[]; warnings?: string[] };
  profile?: unknown;
  raw?: string;
};
export const conformanceCases: ConformanceCase[] = JSON.parse(
  readFileSync(join(process.cwd(), 'tests', 'fixtures', 'profiles', 'conformance.json'), 'utf8'),
).cases;
