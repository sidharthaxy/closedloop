// ClosedLoop must not credit or claim to use a third-party competition dataset whose rules forbid use
// outside that competition; none of it is used (the demo data is synthetic, the ML uses UCI SECOM).
// This fails if the dataset's name or its host's name appears anywhere in the public repo: the UI, the
// agent prompt and manifest, Confluence and Jira templates, README, PROGRESS, docs, ml/ and tests.
// The two names are stored base64-encoded so this file does not mention them either.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['src', 'static/dashboard/src', 'static/dashboard/panel', 'prompts', 'samples', 'manifest.yml',
  'README.md', 'PROGRESS.md', 'PRIVACY.md', 'docs', 'ml', 'tests'];
const SKIP = new Set(['node_modules', 'build', 'dist', '__pycache__', '.venv', 'data']);
const TEXT = /\.(js|jsx|mjs|ts|tsx|json|md|yml|yaml|html|css|csv|txt|py|ipynb)$/;
const NAMES = ['Ym9zY2g=', 'a2FnZ2xl'].map((b) => Buffer.from(b, 'base64').toString('utf8'));
const BANNED = new RegExp(NAMES.join('|'), 'i');

function files(path) {
  let st;
  try { st = statSync(path); } catch { return []; }
  if (st.isFile()) return TEXT.test(path) ? [path] : [];
  return readdirSync(path).filter((n) => !SKIP.has(n)).flatMap((n) => files(join(path, n)));
}

describe('no outside competition dataset named anywhere in the repo', () => {
  const all = ROOTS.flatMap(files);
  it('scans the UI, agent prompt, templates, docs and ml', () => {
    for (const root of ['static/dashboard/src', 'prompts', 'src/confluence', 'src/jira', 'ml', 'docs']) {
      expect(all.some((f) => f.startsWith(root))).toBe(true);
    }
    expect(all).toContain('PROGRESS.md');
  });
  it('finds no mention', () => {
    const hits = all.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((line, i) => (BANNED.test(line) ? `${f}:${i + 1}` : null)).filter(Boolean));
    expect(hits).toEqual([]);
  });
});
