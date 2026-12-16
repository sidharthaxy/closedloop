// Resolver bridge for both Custom UI pages (dashboard and CAPA panel).

import { userMessage } from '../lib/plainError.js';
import Resolver from '@forge/resolver';
import { getAppContext } from '@forge/api';
import { enqueueJob } from '../jobs/jobRunner.js';
import { acceptChunk, cancelImport, confirmImport, startImport } from '../jobs/importCsv.js';
import { listMigrations, pendingMigrations, EXPECTED_TABLES } from '../db/migrations.js';
import { deleteSetting, getSetting, listTables, setSetting } from '../db/queries.js';
import { dataSummary, getImport, listImports } from '../db/importQueries.js';
import { recentSignals } from '../db/detectionQueries.js';
import { readTourStatus, writeTourStatus } from '../db/prefsQueries.js';
import { TOUR, isClientStatus, nextTourStatus, tourView } from '../engine/tour.js';
import { FORMATS, KINDS, templateCsv } from '../engine/importFormats.js';
import { runStep } from '../setup/steps.js';
import { STEPS, STEP_IDS } from '../setup/content.js';
import { jiraSetupClient } from '../jira/setup.js';
import { closeRuleKey } from '../jira/workflowDefinition.js';
import { confluenceSetupClient } from '../confluence/setup.js';
import { getSimDate, isIsoDate, setSimDate, todayUtc } from '../lib/asOf.js';
import { RUN_KEY, runVerification } from '../jobs/verify.js';
import { onDaily } from '../jobs/daily.js';
import { mlCredit } from '../lib/mlCredit.js';
import { loadCapas } from '../db/detectionQueries.js';
import { recentVerdicts } from '../db/verificationQueries.js';
import { auditPagesOfBatch, briefPagesOfBatch, importsOfBatch, setBatchStatus } from '../db/undoQueries.js';
import { addDays, daysBetween, nextCheckpoint } from '../engine/verification.js';
import { definePageResolvers } from './pages.js';
import { defineCapaResolvers } from './capaActions.js';
import { defineDemoResolvers } from './demo.js';
import { DEV_ONLY_REFUSAL, isDev } from './devOnly.js';
import { ensureSchema, guardResolver } from '../db/schema.js';
import { defineMlScoreResolvers } from './mlScores.js';
import { activeVersionWithRows } from '../db/mlScoreQueries.js';
import { sliderOrigin } from '../lib/present.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { AGENT_FIXTURE_KEY } from '../jobs/loadAgentFixture.js';
import { deleteLeftovers, leftoverInventory } from '../db/leftoverQueries.js';
import { demoCapaKeys, demoTaskKeys } from '../db/demoQueries.js';
import { capaJiraClient } from '../jira/capa.js';
import { planLeftovers, removeLeftovers } from '../dev/testLeftovers.js';
import { DEMO_LOCK_KEY } from '../jobs/demoFactory.js';
import { loadConfig } from '../jobs/detect.js';
import { doc } from '../jira/capaText.js';
import { AGENT_FIXTURE_STATIONS, FIXTURE_SOP_TITLE, fixtureSopStorage } from '../demo/agentFixture.js';
import { loadStations as loadStationsForFixture } from '../db/importQueries.js';

// Every resolver below waits for the schema (src/db/schema.js) except these, which handle a missing
// schema themselves: the setup screens and the app shell.
export const SCHEMA_EXEMPT = ['runSetup', 'getSetupStatus', 'getSetupSteps', 'runSetupStep', 'getAppState', 'getTourState', 'setTourStatus'];
const resolver = guardResolver(new Resolver(), { exempt: SCHEMA_EXEMPT, enqueue: enqueueJob, ensure: ensureSchema });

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
const uploadedForCredit = async () => {
  const v = await activeVersionWithRows();
  return v ? { version: v.version, mcc: Math.round(v.mcc * 100) / 100, trainedFrom: v.trainedFrom, trainedTo: v.trainedTo } : null;
};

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
  const summary = await dataSummary({ demoBatchId: (await readJson('demo.state'))?.batchId ?? null });
  return {
    formats,
    pending,
    summary: { ...summary, mlCredit: mlCredit({ uploaded: await uploadedForCredit(), demoStations: summary.mlStations }) },
    imports: await listImports(10),
    detection: { lastRun: raw ? JSON.parse(raw) : null, signals: await recentSignals(30) },
    undo: await readJson('undo.lastRun'),
  };
});

/** "Run detection": queues the detection job (it may call Jira many times, too long for a resolver). */
resolver.define('runDetection', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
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

/** "Import N rows" after "Check files". */
resolver.define('confirmImport', async ({ payload }) => {
  const r = await confirmImport(payload ?? {});
  if (r.error) return r;
  await enqueueJob('importFinish', r.event);
  return { queued: true };
});

/** "Choose a corrected file": drops a checked import. */
resolver.define('cancelImport', async ({ payload }) => cancelImport(payload ?? {}));

/** Status and progress of one import, with its error list. */
resolver.define('getImport', async ({ payload }) => {
  const row = await getImport(String(payload?.importId ?? ''));
  if (!row) return { error: 'Unknown import.' };
  const { header, errors_json: errorsJson, ...rest } = row;
  return { ...rest, errors: errorsJson ? JSON.parse(errorsJson) : [] };
});

// ---------- simulated date, verification, undo (M7) ----------

const MAX_SIM_DAYS = 400;
const BEFORE_BATCHES = 'This file was imported before imports had batches, so ClosedLoop cannot tell its rows apart. '
  + 'Import the same file again (unchanged rows are added to the new import), then undo the new import.';
const readJson = async (key) => {
  try {
    const raw = await getSetting(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null; // before the first setup run there is no settings table
  }
};

/** Shown on every page: the simulated date (if any), today, and whether dev-only tools show. */
// ---------- guided tour (per user; accountId from the invocation context only) ----------

resolver.define('getTourState', async ({ context }) => {
  const accountId = context?.accountId;
  if (!accountId) return { status: TOUR.DONE, autoOpen: false, dot: false };
  try {
    const { stored, firstVisit } = await readTourStatus(accountId);
    return tourView(stored, firstVisit);
  } catch (e) {
    // Before Setup has created user_prefs: no popover by itself; the i button still starts the tour.
    return { status: TOUR.NEW, autoOpen: false, dot: false };
  }
});

resolver.define('setTourStatus', async ({ payload, context }) => {
  const accountId = context?.accountId;
  if (!accountId) return { error: 'No user.' };
  let stored = null;
  try {
    ({ stored } = await readTourStatus(accountId));
  } catch (e) {
    return { error: 'Run Setup first.' };
  }
  const next = nextTourStatus(stored, payload?.event);
  if (next && isClientStatus(next)) await writeTourStatus(accountId, next);
  return tourView(next ?? stored, false);
});

resolver.define('getAppState', async () => {
  let simDate = null;
  try {
    simDate = await getSimDate();
  } catch (e) {
    simDate = null;
  }
  const today = todayUtc();
  // "Day N after the fix" counts from the latest effective date on the board (the slider's origin).
  let origin = today;
  let hasFix = false;
  if (simDate) {
    try {
      const [capas, verdicts] = await Promise.all([loadCapas(), recentVerdicts(200)]);
      origin = sliderOrigin(capas, verdicts, today);
      hasFix = capas.some((c) => c.effectiveDate) || verdicts.some((v) => v.effectiveDate);
    } catch (e) {
      origin = today;
    }
  }
  const schema = await ensureSchema({ enqueue: enqueueJob, reason: 'getAppState' });
  // Setup done: it has recorded the CAPA project (settings exist only once the schema is there).
  let setupDone = false;
  if (schema.ready) {
    try {
      setupDone = Boolean((await loadConfig()).projectKey);
    } catch (e) {
      setupDone = false;
    }
  }
  return {
    simDate, today, asOf: simDate ?? today, origin, hasFix, isDev: isDev(),
    // While migrations are pending the page shows "Updating the database" instead of the tabs.
    // neverSetUp: a fresh install whose first setup has not finished; the Setup tab still opens.
    updating: !schema.ready, neverSetUp: Boolean(schema.neverSetUp), setupDone,
  };
});

/** Time slider: sets settings.simDate and runs verification as of that date. */
resolver.define('setSimDate', async ({ payload }) => {
  const date = String(payload?.date ?? '');
  const today = todayUtc();
  if (!isIsoDate(date)) return { error: 'Pick a date.' };
  if (date < today) return { error: 'The simulated date cannot be before today.' };
  if (date > addDays(today, MAX_SIM_DAYS)) return { error: `The simulated date can be at most ${MAX_SIM_DAYS} days ahead.` };
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'verification' });
    return { needsSetup: true, pending };
  }
  await setSimDate(date === today ? null : date);
  const run = await runVerification(date, { reason: 'slider' });
  return { simDate: date === today ? null : date, run };
});

/** "Back to today": clears the date only; verdicts made on simulated dates stay, marked simulated. */
resolver.define('clearSimDate', async () => {
  await setSimDate(null);
  return { simDate: null, today: todayUtc() };
});

/** "Run verification now", as of the working date. */
resolver.define('runVerification', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'verification' });
    return { needsSetup: true, pending };
  }
  const asOf = (await getSimDate()) ?? todayUtc();
  return { run: await runVerification(asOf, { reason: 'button' }) };
});

/** The Demo tab: the latest run, every CAPA with its clock, and recent verdicts. */
resolver.define('getVerificationState', async () => {
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) return { pending, run: null, capas: [], verdicts: [] };
  const simDate = await getSimDate();
  const asOf = simDate ?? todayUtc();
  const [capas, verdicts] = await Promise.all([loadCapas(), recentVerdicts(60)]);
  const last = new Map();
  for (const v of verdicts) if (!last.has(v.capaKey)) last.set(v.capaKey, v);
  const rows = capas.map((c) => {
    const lv = last.get(c.issueKey) ?? null;
    const day = c.effectiveDate && asOf >= c.effectiveDate ? daysBetween(c.effectiveDate, asOf) : null;
    const lastCp = lv && lv.effectiveDate === c.effectiveDate ? lv.checkpoint : 0;
    return {
      key: c.issueKey, stationCode: c.stationCode, shift: c.shift, defectCode: c.defectCode, stage: c.stage,
      effectiveDate: c.effectiveDate, eReason: c.eReason, day, reopenCount: c.reopenCount, escalated: c.escalated,
      outcome: c.outcome, rootCauseCategory: c.rootCauseCategory,
      lastVerdict: lv ? { checkpoint: lv.checkpoint, verdict: lv.verdict, asOf: lv.asOf, simulated: lv.simulated } : null,
      next: c.effectiveDate && !['CLOSED', 'UNDONE', 'DELETED', 'ESCALATED'].includes(c.stage) ? nextCheckpoint(c.effectiveDate, lastCp) : null,
    };
  }).sort((a, b) => (a.key < b.key ? 1 : -1));
  return {
    pending, simDate, asOf, run: await readJson(RUN_KEY), capas: rows, verdicts: verdicts.slice(0, 30),
    fixture: await readJson('fixture.lastRun'), agentFixture: await readJson(AGENT_FIXTURE_KEY), undo: await readJson('undo.lastRun'),
  };
});

/** "Undo import": removes one batch (queued: it may close CAPAs in Jira). */
resolver.define('undoImport', async ({ payload }) => {
  const batchId = String(payload?.batchId ?? '');
  const imports = await importsOfBatch(batchId);
  if (!imports.length) return { error: 'Unknown import.' };
  // Imported before batch ids existed (M7): its rows carry no batch, so there is nothing to remove by batch.
  if (imports.every((i) => !i.batchId)) return { error: BEFORE_BATCHES };
  if (imports.some((i) => !['DONE', 'REJECTED', 'FAILED', 'UNDONE', 'CANCELLED'].includes(i.status))) {
    return { error: 'An import of this batch is still running: wait for it to finish.' };
  }
  if (imports.every((i) => i.status === 'UNDONE')) return { error: 'This import was already undone.' };
  if (imports.some((i) => i.demo)) return { error: 'This is the demo factory: remove it with "Remove demo data" on the Demo tab, which also removes its CAPAs and SOP pages.' };
  // Shift briefs ClosedLoop published for this batch's CAPAs go with it (read before the job deletes the rows).
  const briefIds = [...await briefPagesOfBatch(batchId), ...await auditPagesOfBatch(batchId)];
  await setBatchStatus(batchId, 'UNDOING');
  const jobId = await enqueueJob('undoImport', { batchId });
  let briefs = 0;
  for (const id of briefIds) {
    try { if (await sopClient.deletePage(id)) briefs += 1; } catch (e) { console.warn(`[undo] brief page ${id} not deleted: ${e.message}`); }
  }
  // The agent fixture's test SOP page goes with its batch. Deleted here, as the user who created it.
  const fixture = await readJson(AGENT_FIXTURE_KEY);
  let sopPage = null;
  if (fixture?.batchId === batchId && fixture.sopPageId) {
    try {
      sopPage = (await sopClient.deletePage(fixture.sopPageId)) ? 'deleted' : 'already gone';
      await setSetting(AGENT_FIXTURE_KEY, JSON.stringify({ ...fixture, sopPageId: null, status: 'UNDONE', message: `Undone; test SOP page ${sopPage}.` }));
    } catch (e) {
      sopPage = `not deleted: ${userMessage(e, 'deleting the test SOP page')}`;
    }
  }
  return { queued: true, jobId, sopPage, briefsDeleted: briefs };
});

/**
 * Dev only: the M5 agent fixture (line L2, stations L2_S35..37). Creates the test SOP page in the
 * QMS space as the user, then queues the import of the four files. Refused outside development.
 */
resolver.define('loadAgentFixture', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'fixture' });
    return { needsSetup: true, pending };
  }
  if (await getSimDate()) return { error: 'Go back to today first: the fixture is built around today.' };
  const space = await qmsSpace();
  if (!space?.sopsPageId) return { error: 'Run Setup first: the fixture adds a test SOP page under SOPs in the QMS space.' };
  const taken = (await loadStationsForFixture()).filter((st) => AGENT_FIXTURE_STATIONS.includes(st.code)).map((st) => st.code);
  if (taken.length) return { error: `${taken.join(', ')} already exist: undo the earlier agent fixture import on the Data tab first.` };
  const existing = await sopClient.findSopPage(space.spaceId, 'SOP-L2-S35');
  if (existing) return { error: `"${existing.title}" already exists in ${space.spaceKey}. Undo the earlier agent fixture (or remove that page) first.` };
  const page = await sopClient.createPage({ spaceId: space.spaceId, parentId: space.sopsPageId, title: FIXTURE_SOP_TITLE, storage: fixtureSopStorage() });
  await setSetting(AGENT_FIXTURE_KEY, JSON.stringify({ at: new Date().toISOString(), status: 'QUEUED', sopPageId: page.id, message: 'Importing…' }));
  const jobId = await enqueueJob('loadAgentFixture', { sopPageId: page.id });
  return { queued: true, jobId, sopPageId: page.id };
});

/**
 * Dev only: "Remove test leftovers" (CAPAs, rows and undone imports that earlier milestone tests left
 * and that are not tagged demo). planTestLeftovers lists them; removeTestLeftovers deletes exactly
 * that list, recomputed, and only if it still matches what the person saw (count of each kind).
 */
const leftoverDeps = async () => ({
  db: { leftoverInventory, demoCapaKeys, demoTaskKeys, deleteLeftovers },
  jira: capaJiraClient,
  projectKey: (await loadConfig()).projectKey,
  batchId: await getSetting(DEMO_LOCK_KEY),
  comment: (why) => leftoverComment(why),
});
const planSummary = (p) => ({
  issues: p.issues, capas: p.capas, stations: p.stations.map((s) => s.code), imports: p.imports.map((i) => i.file), rows: p.rows,
  preBatch: { imports: p.preBatch.imports.map((i) => `${i.file} (${i.rows} rows)`), production: p.preBatch.production, defects: p.preBatch.defects },
  fingerprint: [p.issues.map((i) => i.key).join(','), p.capas.map((c) => c.key).join(','), p.stations.map((s) => s.id).join(','), p.imports.map((i) => i.id).join(','),
    p.preBatch.imports.map((i) => i.id).join(','), p.preBatch.production, p.preBatch.defects].join('|'),
});
// Dev only: runs what the daily scheduled trigger runs (stale uploads, verification as of the working
// date, then detection queued), so the simulated-date rules can be checked without waiting a day.
resolver.define('runDailyNow', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  await onDaily();
  return { queued: true, asOf: (await getSimDate()) ?? todayUtc() };
});
resolver.define('getDetectionRun', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  try { return { run: JSON.parse((await getSetting('detection.lastRun')) ?? 'null') }; } catch (e) { return { run: null }; }
});

resolver.define('planTestLeftovers', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  return planSummary(await planLeftovers(await leftoverDeps()));
});
resolver.define('removeTestLeftovers', async ({ payload }) => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  const deps = await leftoverDeps();
  const plan = await planLeftovers(deps);
  if (planSummary(plan).fingerprint !== String(payload?.fingerprint ?? '')) return { error: 'The list changed since it was shown. Check it again.' };
  const r = await removeLeftovers(plan, deps);
  await deleteSetting('fixture.lastRun');
  await deleteSetting(AGENT_FIXTURE_KEY);
  await deleteSetting('undo.lastRun'); // its note names the test imports and CAPAs just removed
  console.log(`[leftovers] deleted ${r.deleted.join(', ') || 'no issues'}; closed ${r.closed.join(', ') || 'none'}; rows ${JSON.stringify(r.rows)}`);
  return r;
});

/** Dev only: the M7 verification fixture (line L9). Refused outside the development environment. */
resolver.define('loadM7Fixture', async () => {
  if (!isDev()) return { error: DEV_ONLY_REFUSAL };
  const pending = pendingMigrations(await appliedMigrationNames());
  if (pending.length) {
    await enqueueJob('setup', { reason: 'fixture' });
    return { needsSetup: true, pending };
  }
  const jobId = await enqueueJob('loadM7Fixture', {});
  return { queued: true, jobId };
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
  appAccountId: () => jiraSetupClient.appAccountId(),
  closeRuleKey: () => {
    const { appAri, environmentAri } = getAppContext();
    return closeRuleKey({ appId: appAri.appId, environmentId: environmentAri.environmentId });
  },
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

definePageResolvers(resolver, { pendingMigrations: async () => pendingMigrations(await appliedMigrationNames()) });
defineCapaResolvers(resolver, { pendingMigrations: async () => pendingMigrations(await appliedMigrationNames()) });
defineDemoResolvers(resolver, { pendingMigrations: async () => pendingMigrations(await appliedMigrationNames()) });
defineMlScoreResolvers(resolver, {
  pendingMigrations: async () => pendingMigrations(await appliedMigrationNames()),
  queueSetup: () => enqueueJob('setup', { reason: 'ml-scores' }),
});

export const uiResolver = resolver.getDefinitions();

function leftoverComment(why) {
  return doc({ type: 'paragraph', content: [{ type: 'text', text: `Test leftovers removed: ClosedLoop could not delete this test issue (Jira said: ${why}), so it closes it instead.` }] });
}
