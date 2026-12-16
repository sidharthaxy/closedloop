// ClosedLoop must not credit or claim to use the Hosted "outside competition" data:
// the competition's rules forbid use outside it, and none of it is used (the demo data is synthetic).
// This fails if "Outside" or "Hosted" appears in anything a user, the agent or a generated page or
// comment can show: the UI, the agent prompt and manifest, Confluence and Jira templates, the README.
// ml/model_card.md is exempt (it states that no Outside data was used) and is not scanned.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['src', 'static/dashboard/src', 'static/dashboard/panel', 'prompts', 'samples', 'manifest.yml', 'README.md'];
const SKIP = new Set(['node_modules', 'build', 'dist']);
const TEXT = /\.(js|jsx|mjs|ts|tsx|json|md|yml|yaml|html|css|csv|txt)$/;
const BANNED = /outside|hosted/i;

function files(path) {
  let st;
  try { st = statSync(path); } catch { return []; }
  if (st.isFile()) return TEXT.test(path) ? [path] : [];
  return readdirSync(path).filter((n) => !SKIP.has(n)).flatMap((n) => files(join(path, n)));
}

describe('no Outside or Hosted credit in anything user-facing', () => {
  const all = ROOTS.flatMap(files);
  it('scans the UI, agent prompt, page and comment templates', () => {
    expect(all.some((f) => f.startsWith('static/dashboard/src'))).toBe(true);
    expect(all.some((f) => f.startsWith('prompts'))).toBe(true);
    expect(all.some((f) => f.startsWith('src/confluence'))).toBe(true);
    expect(all.some((f) => f.startsWith('src/jira'))).toBe(true);
  });
  it('finds no mention', () => {
    const hits = all.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((line, i) => (BANNED.test(line) ? `${f}:${i + 1}: ${line.trim()}` : null)).filter(Boolean));
    expect(hits).toEqual([]);
  });
});
