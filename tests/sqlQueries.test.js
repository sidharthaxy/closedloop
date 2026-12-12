// Static guard for SQL text: Forge SQL rejects a bound parameter in LIMIT or OFFSET
// ("ERROR 1210: Incorrect arguments to LIMIT", seen live on 12 Dec 2026).

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '..', 'src', 'db');

describe('SQL in src/db', () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    it(`${file} never binds LIMIT or OFFSET`, () => {
      const text = readFileSync(join(dir, file), 'utf8');
      expect(text).not.toMatch(/\b(LIMIT|OFFSET)\s+\?/i);
    });
  }
});
