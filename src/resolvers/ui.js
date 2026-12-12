// Resolver bridge for both Custom UI pages (dashboard and CAPA panel).

import Resolver from '@forge/resolver';
import { enqueueJob } from '../jobs/jobRunner.js';
import { listMigrations, EXPECTED_TABLES } from '../db/migrations.js';
import { getSetting, listTables } from '../db/queries.js';

const resolver = new Resolver();

// "Run setup": schema changes take too long for a UI call, so queue them.
resolver.define('runSetup', async () => {
  const jobId = await enqueueJob('setup');
  return { queued: true, jobId };
});

// Setup status: the live table list (SHOW TABLES), applied migrations and the last job result.
// Before the first setup run the settings table does not exist, so each read is guarded.
resolver.define('getSetupStatus', async () => {
  const tables = await listTables();
  let migrations = [];
  try {
    migrations = await listMigrations();
  } catch (e) {
    migrations = [];
  }
  let lastRun = null;
  if (tables.includes('settings')) {
    const raw = await getSetting('setup.lastRun');
    lastRun = raw ? JSON.parse(raw) : null;
  }
  return {
    query: 'SHOW TABLES',
    tables,
    expected: EXPECTED_TABLES,
    missing: EXPECTED_TABLES.filter((t) => !tables.includes(t)),
    // Distinct names: the tracking table can hold a name twice if two runs raced (fixed now).
    migrations: [...new Set(migrations.map((m) => m.name))].sort(),
    lastRun,
  };
});

export const uiResolver = resolver.getDefinitions();
