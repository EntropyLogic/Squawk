import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('approved brand assets', () => {
  for (const name of ['squawk-parrot-full-color.svg','squawk-logo-horizontal-white-type.svg','squawk-favicon.svg']) {
    it(`includes ${name}`, () => {
      const path = join(process.cwd(),'public','brand',name);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path,'utf8')).toContain('<svg');
    });
  }
});
