// Resolver bridge for both Custom UI pages (dashboard and CAPA panel).

import Resolver from '@forge/resolver';
import { enqueueJob } from '../jobs/jobRunner.js';
import { acceptChunk, startImport } from '../jobs/importCsv.js';
import { listMigrations, pendingMigrations, EXPECTED_TABLES } from '../db/migrations.js';
import { getSetting, listTables, setSetting } from '../db/queries.js';
import { dataSummary, getImport, listImports } from '../db/importQueries.js';
import { recentSignals } from '../db/detectionQueries.js';
import { FORMATS, KINDS, templateCsv } from '../engine/importFormats.js';
import { runStep } from '../setup/steps.js';
import { STEPS, STEP_IDS } from '../setup/content.js';
import { jiraSetupClient } from '../jira/setup.js';
import { confluenceSetupClient } from '../confluence/setup.js';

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
  if (pending.length) return { formats, pending, summary: null, imports: [], detection: null };
  const raw = await getSetting('detection.lastRun');
  return {
    formats,
    pending,
    summary: await dataSummary(),
    imports: await listImports(10),
    detection: { lastRun: raw ? JSON.parse(raw) : null, signals: await recentSignals(30) },
  };
});

/** "Run detection": queues the detection job (it may call Jira many times, too long for a resolver). */
resolver.define('runDetection', async () => {
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'detection' });
    return { needsSetup: true, pending };
  }
  const jobId = await enqueueJob('detect', { reason: 'button' });
  return { queued: true, jobId };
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

// ---------- Setup tab: Jira project, issue types, Confluence space and pages ----------

/**
 * What Setup created lives in settings: 'setup.state' (ids and keys of everything ClosedLoop made or
 * adopted), plus 'capaProjectKey' and 'qmsSpaceKey' for the rest of the app. Written only on change.
 */
const setupStore = {
  async load() {
    const raw = await getSetting('setup.state');
    return raw ? JSON.parse(raw) : null;
  },
  async save(state) {
    await setSetting('setup.state', JSON.stringify(state));
    const keys = { capaProjectKey: state.project?.key, qmsSpaceKey: state.space?.key };
    for (const [k, v] of Object.entries(keys)) {
      if (v && (await getSetting(k)) !== v) await setSetting(k, v);
    }
  },
};

const setupDeps = (context) => ({
  jira: jiraSetupClient,
  confluence: confluenceSetupClient,
  store: setupStore,
  // The project lead is the person who clicked, taken from the invocation context.
  accountId: context?.accountId ?? null,
});

/** The checklist and the step ids, without checking anything (fast first paint). */
resolver.define('getSetupSteps', async () => ({ steps: STEPS }));

/**
 * Checks (apply: false) or runs (apply: true) one checklist step as the user. One step per call keeps
 * each call short; the Setup tab runs them in order.
 */
resolver.define('runSetupStep', async ({ payload, context }) => {
  const step = String(payload?.step ?? '');
  if (!STEP_IDS.includes(step)) return { id: step, status: 'error', detail: 'Unknown setup step.' };
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'product-setup' });
    return { id: step, status: 'waiting', needsSetup: true, detail: 'The database is being set up first.' };
  }
  return runStep(step, { apply: Boolean(payload?.apply) }, setupDeps(context));
});

export const uiResolver = resolver.getDefinitions();
