// Dev-only controls must not render or respond in production. The resolver module is loaded for real
// with Forge reporting PRODUCTION; each dev-only resolver must refuse before it touches anything.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync as readdir } from 'node:fs';

const handlers = new Map();
let environmentType = 'PRODUCTION';
vi.mock('@forge/resolver', () => ({
  default: class { define(name, fn) { handlers.set(name, fn); } getDefinitions() { return {}; } },
}));
vi.mock('@forge/api', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, getAppContext: () => ({ environmentType, appAri: { appId: 'x' }, environmentAri: { environmentId: 'y' } }) };
});

vi.mock('../src/db/schema.js', async (importOriginal) => ({ ...(await importOriginal()), ensureSchema: async () => ({ ready: true }) }));

const { DEV_ONLY_RESOLVERS, DEV_ONLY_REFUSAL } = await import('../src/resolvers/devOnly.js');
await import('../src/resolvers/ui.js');

describe('dev-only resolvers in production', () => {
  it('are all registered', () => {
    for (const name of DEV_ONLY_RESOLVERS) expect(handlers.has(name), name).toBe(true);
  });

  it.each(DEV_ONLY_RESOLVERS)('%s refuses', async (name) => {
    environmentType = 'PRODUCTION';
    const r = await handlers.get(name)({ payload: {}, context: { accountId: 'acc-1' } });
    expect(r).toEqual({ error: DEV_ONLY_REFUSAL });
  });

  it('refuse in staging and when the environment is unknown too', async () => {
    for (const env of ['STAGING', undefined]) {
      environmentType = env;
      expect(await handlers.get('runDailyNow')({ payload: {} })).toEqual({ error: DEV_ONLY_REFUSAL });
    }
  });
});

describe('dev-only controls in the Demo tab', () => {
  const demo = readFileSync('static/dashboard/src/DemoTab.jsx', 'utf8');
  const dev = readFileSync('static/dashboard/src/DevTools.jsx', 'utf8');
  const ui = readdir('static/dashboard/src').filter((f) => /\.jsx?$/.test(f) && f !== 'DevTools.jsx');

  it('render only through DevTools, and DevTools only when isDev is exactly true', () => {
    expect(demo.match(/<DevTools\b/g)).toHaveLength(1);
    expect(demo).toMatch(/\{appState\?\.isDev === true && \(\s*<DevTools\b/);
    for (const f of ui) expect(readFileSync(`static/dashboard/src/${f}`, 'utf8'), f).not.toMatch(/Dev only/);
    expect(dev.match(/Dev only<\/Lozenge>/g)).toHaveLength(4);
  });

  it('every dev-only resolver the UI calls is on the server list', () => {
    const called = [...new Set([...`${demo}\n${dev}`.matchAll(/invoke\('([A-Za-z0-9]+)'/g)].map((m) => m[1]))];
    const devCalls = called.filter((n) => /Fixture|Leftovers|DailyNow|DetectionRun/.test(n));
    expect(devCalls.sort()).toEqual(['getDetectionRun', 'loadAgentFixture', 'loadM7Fixture', 'planTestLeftovers', 'removeTestLeftovers', 'runDailyNow']);
    for (const n of devCalls) expect(DEV_ONLY_RESOLVERS).toContain(n);
  });

  it('getAppState says isDev only in development', async () => {
    environmentType = 'PRODUCTION';
    expect(readFileSync('src/resolvers/ui.js', 'utf8')).toMatch(/isDev: isDev\(\)/);
  });
});


