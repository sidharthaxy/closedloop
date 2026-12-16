// A fresh install or an upgrade must never meet a missing table: every entry point checks for
// pending migrations first (src/db/schema.js).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const handlers = new Map();
let schema = { ready: false, pending: ['v072_create_ml_score_events'], neverSetUp: false, message: 'updating' };
vi.mock('@forge/resolver', () => ({
  default: class { define(name, fn) { handlers.set(name, fn); } getDefinitions() { return {}; } },
}));
vi.mock('../src/db/schema.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, ensureSchema: async () => schema };
});

const real = await vi.importActual('../src/db/schema.js');
const { SCHEMA_EXEMPT } = await import('../src/resolvers/ui.js');
const { action } = await import('../src/actions/common.js');
const { migrateIfPending } = await import('../src/jobs/jobRunner.js');
const { onDaily } = await import('../src/jobs/daily.js');
const { MIGRATIONS } = await import('../src/db/migrations.js');

const all = MIGRATIONS.map(([name]) => ({ name }));

describe('ensureSchema', () => {
  beforeEach(() => real.resetSchemaGuard());

  it('is ready when every migration is applied, and does not ask again', async () => {
    const list = vi.fn(async () => all);
    expect(await real.ensureSchema({ list })).toEqual({ ready: true });
    expect(await real.ensureSchema({ list })).toEqual({ ready: true });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('queues the setup job once a minute while migrations are pending', async () => {
    const enqueue = vi.fn(async () => 'job');
    let t = 1_000_000;
    const list = async () => all.slice(0, -2);
    const a = await real.ensureSchema({ list, enqueue, now: () => t });
    expect(a).toMatchObject({ ready: false, queued: true, neverSetUp: false, pending: MIGRATIONS.slice(-2).map(([n]) => n) });
    t += 30_000;
    expect(await real.ensureSchema({ list, enqueue, now: () => t })).toMatchObject({ ready: false, queued: false });
    t += 31_000;
    await real.ensureSchema({ list, enqueue, now: () => t });
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledWith('setup', { reason: 'schema:auto' });
  });

  it('a fresh install (no migrations table) is "never set up"', async () => {
    const r = await real.ensureSchema({ list: async () => { throw new Error('no table'); } });
    expect(r).toMatchObject({ ready: false, neverSetUp: true });
    expect(r.pending).toHaveLength(MIGRATIONS.length);
  });
});

describe('every resolver waits for the schema', () => {
  it('only the setup screens and the app shell are exempt', () => {
    expect(SCHEMA_EXEMPT.sort()).toEqual(['getAppState', 'getSetupStatus', 'getSetupSteps', 'getTourState', 'runSetup', 'runSetupStep', 'setTourStatus']);
  });

  it('every other resolver (tabs, imports, demo, scores card, CAPA panel) answers "updating" without running', async () => {
    schema = { ready: false, pending: ['v072_create_ml_score_events'], neverSetUp: false, message: real.UPDATING_TEXT };
    const guarded = [...handlers.keys()].filter((n) => !SCHEMA_EXEMPT.includes(n));
    expect(guarded.length).toBeGreaterThan(30);
    for (const n of ['getDataOverview', 'startImport', 'loadDemoFactory', 'getMlScores', 'checkMlScores', 'getPanel', 'getScorecard']) {
      if (handlers.has(n)) expect(guarded).toContain(n);
    }
    for (const name of guarded) {
      const r = await handlers.get(name)({ payload: {}, context: { accountId: 'acc-1', extension: {} } });
      expect(r, name).toEqual({ ok: false, needsSetup: true, updating: true, pending: schema.pending, error: real.UPDATING_TEXT, errors: [real.UPDATING_TEXT] });
    }
  });

  it('only src/resolvers/ui.js makes a Resolver, and it is guarded before any define', () => {
    const files = readdirSync('src', { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => `src/${f}`);
    expect(files.filter((f) => /new Resolver\(/.test(readFileSync(f, 'utf8')))).toEqual(['src/resolvers/ui.js']);
    const ui = readFileSync('src/resolvers/ui.js', 'utf8');
    expect(ui.indexOf('guardResolver(new Resolver()')).toBeGreaterThan(0);
    expect(ui.indexOf('guardResolver(new Resolver()')).toBeLessThan(ui.indexOf('resolver.define('));
  });
});

describe('agent actions, queue jobs and the daily trigger', () => {
  it('an action answers UPDATING while migrations are pending, NOT_SET_UP on a fresh install', async () => {
    const run = (s) => action('t', async () => ({ x: 1 }), { schema: async () => s })({}, {});
    expect((await run({ ready: false, neverSetUp: false })).error.code).toBe('UPDATING');
    expect((await run({ ready: false, neverSetUp: true })).error.code).toBe('NOT_SET_UP');
    expect(await run({ ready: true })).toMatchObject({ ok: true, x: 1 });
  });

  it('every Rovo action handler goes through action()', () => {
    const manifest = readFileSync('manifest.yml', 'utf8');
    const index = readFileSync('src/index.js', 'utf8');
    const names = [...manifest.matchAll(/handler: index\.(\w+)/g)].map((m) => m[1]).filter((n) => !['uiResolver', 'jobRunner', 'onLifecycle', 'onDaily'].includes(n));
    expect(names.length).toBeGreaterThanOrEqual(9);
    for (const n of names) {
      const m = index.match(new RegExp(`export \\{ (?:(\\w+) as )?${n} \\} from '\\./actions/(\\w+)\\.js'`));
      const local = m ? (m[1] ?? n) : null;
      expect(local, n).not.toBeNull();
      const src = readFileSync(`src/actions/${m[2]}.js`, 'utf8');
      expect(src, n).toMatch(new RegExp(`export const ${local} = action\\(`));
    }
  });

  it('a queue job applies pending migrations before its work; nothing when complete', async () => {
    const migrate = vi.fn(async () => ['v072_create_ml_score_events']);
    expect(await migrateIfPending({ ensure: async () => ({ ready: false, pending: ['v072'] }), migrate })).toEqual(['v072_create_ml_score_events']);
    expect(await migrateIfPending({ ensure: async () => ({ ready: true }), migrate })).toEqual([]);
    expect(migrate).toHaveBeenCalledTimes(1);
  });

  it('the daily trigger queues the update and skips its checks while migrations are pending', async () => {
    expect(await onDaily({ ensure: async () => ({ ready: false, pending: ['v072'] }) })).toEqual({ skipped: true });
  });

  it('the install and upgrade trigger queues setup', () => {
    const m = readFileSync('manifest.yml', 'utf8');
    expect(m).toMatch(/avi:forge:installed:app/);
    expect(m).toMatch(/avi:forge:upgraded:app/);
    expect(readFileSync('src/jobs/lifecycle.js', 'utf8')).toMatch(/enqueueJob\('setup'/);
  });
});
