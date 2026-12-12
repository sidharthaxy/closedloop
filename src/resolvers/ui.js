// Resolver bridge for both Custom UI pages (dashboard and CAPA panel).

import Resolver from '@forge/resolver';
import { enqueueJob } from '../jobs/jobRunner.js';
import { acceptChunk, startImport } from '../jobs/importCsv.js';
import { listMigrations, pendingMigrations, EXPECTED_TABLES } from '../db/migrations.js';
import { getSetting, listTables } from '../db/queries.js';
import { dataSummary, getImport, listImports } from '../db/importQueries.js';
import { FORMATS, KINDS, templateCsv } from '../engine/importFormats.js';

const resolver = new Resolver();

async function appliedMigrationNames() {
  try {
    return (await listMigrations()).map((m) => m.name);
  } catch (e) {
    return []; // the migrations table does not exist before the first setup run
  }
}

// "Run setup": schema changes take too long for a UI call, so queue them.
resolver.define('runSetup', async () => {
  const jobId = await enqueueJob('setup', { reason: 'button' });
  return { queued: true, jobId };
});

// Setup status: the live table list (SHOW TABLES), applied and pending migrations, the last job result.
// Before the first setup run the settings table does not exist, so each read is guarded.
resolver.define('getSetupStatus', async () => {
  const tables = await listTables();
  const applied = await appliedMigrationNames();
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
    // Distinct names: the tracking table can hold a name twice if two runs raced (fixed in M0).
    migrations: [...new Set(applied)].sort(),
    pending: pendingMigrations(applied),
    lastRun,
  };
});

// ---------- Data tab ----------

/** Formats and templates, what is stored, and recent imports. */
resolver.define('getDataOverview', async () => {
  const pending = pendingMigrations(await appliedMigrationNames());
  const formats = KINDS.map((kind) => ({
    kind,
    label: FORMATS[kind].label,
    fileName: FORMATS[kind].fileName,
    columns: FORMATS[kind].columns,
    help: FORMATS[kind].help,
    template: templateCsv(kind),
  }));
  if (pending.length) return { formats, pending, summary: null, imports: [] };
  return { formats, pending, summary: await dataSummary(), imports: await listImports(10) };
});

/**
 * Starts an import. If the database is behind the code (a new migration not applied yet), queues
 * setup and returns { needsSetup: true }; the Data tab waits for setup and then starts again.
 */
resolver.define('startImport', async ({ payload, context }) => {
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'import' });
    return { needsSetup: true, pending };
  }
  // The caller is taken from the invocation context, never from the payload.
  return startImport(payload ?? {}, context?.accountId ?? null);
});

/** Puts one chunk of an import onto the job queue. */
resolver.define('importChunk', async ({ payload }) => {
  const r = await acceptChunk(payload ?? {});
  if (r.error) return r;
  await enqueueJob('importChunk', r.event);
  return { queued: true };
});

/** Status and progress of one import, with its error list. */
resolver.define('getImport', async ({ payload }) => {
  const row = await getImport(String(payload?.importId ?? ''));
  if (!row) return { error: 'Unknown import.' };
  const { header, errors_json: errorsJson, ...rest } = row;
  return { ...rest, errors: errorsJson ? JSON.parse(errorsJson) : [] };
});

export const uiResolver = resolver.getDefinitions();
