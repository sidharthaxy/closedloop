// Async event consumer for the closedloop-jobs queue (@forge/events v2: the handler receives
// the event directly; the data pushed is on event.body).

import { Queue } from '@forge/events';
import { runSetupJob } from './runSetup.js';
import { ensureSchema } from '../db/schema.js';
import { runMigrations } from '../db/migrations.js';
import { DETECTION_KINDS, importChunkJob, importFinishJob } from './importCsv.js';
import { detectJob } from './detect.js';
import { verifyBatchJob } from './verify.js';
import { undoImportJob } from './undoImport.js';
import { loadM7FixtureJob } from './loadM7Fixture.js';
import { loadAgentFixtureJob } from './loadAgentFixture.js';
import { demoLoadJob, demoRemoveJob } from './demoFactory.js';

export const JOB_QUEUE_KEY = 'closedloop-jobs';

// After line data or defects are imported, detection runs as its own job (unless the line data
// came with a defects file: then after that file, so CAPAs get the right defect code).
const importHooks = {
  onDone: async (imp) => {
    const wanted = imp.run_detection === undefined || imp.run_detection === null || Number(imp.run_detection) === 1 || imp.run_detection === true;
    if (DETECTION_KINDS.has(imp.kind) && wanted) await enqueueJob('detect', { reason: 'import', importId: imp.id });
  },
};

const JOBS = {
  setup: runSetupJob,
  importChunk: (body) => importChunkJob(body, undefined, undefined, importHooks),
  importFinish: (body) => importFinishJob(body, undefined, undefined, importHooks),
  detect: (body) => detectJob(body),
  verifyBatch: (body) => verifyBatchJob(body),
  undoImport: (body) => undoImportJob(body),
  loadM7Fixture: (body) => loadM7FixtureJob(body),
  loadAgentFixture: (body) => loadAgentFixtureJob(body),
  demoLoad: (body) => demoLoadJob(body),
  demoRemove: (body) => demoRemoveJob(body),
};

// Every job that changes the database runs one at a time per installation, under one concurrency
// key (async events API: push({ body, concurrency: { key, limit } }); counters are per installation
// and keep the same limit for every event with the key). This stops two setup runs from both
// applying migrations (seen in M0), keeps an import from running while migrations change the
// schema, and lets the consumer that stores an import's last chunk finish the import alone.
const DB_CONCURRENCY = { key: 'db', limit: 1 };

/** Pushes one job onto the queue and returns its Forge job id. */
export async function enqueueJob(type, data = {}) {
  if (!JOBS[type]) throw new Error(`Unknown job type: ${type}`);
  const queue = new Queue({ key: JOB_QUEUE_KEY });
  const { jobId } = await queue.push({ body: { ...data, type }, concurrency: DB_CONCURRENCY });
  return jobId;
}

/** Applies pending migrations; a no-op (one SELECT) when the schema is complete. */
export async function migrateIfPending({ ensure = ensureSchema, migrate = runMigrations } = {}) {
  const s = await ensure({});
  if (s.ready) return [];
  const applied = await migrate();
  console.log(`[jobs] applied pending migrations before the job: ${JSON.stringify(applied)}`);
  return applied;
}

export async function jobRunner(event) {
  const body = event?.body ?? {};
  const job = JOBS[body.type];
  if (!job) {
    console.error(`[jobs] unknown job type ${JSON.stringify(body.type)}`);
    return;
  }
  // retryContext is only present when the queue retries an event.
  const retryCount = event?.retryContext?.retryCount ?? 0;
  // A job may need a table a newer version added: apply pending migrations first (the queue may run
  // DDL; the 'db' concurrency key keeps this from running beside another job or setup).
  if (body.type !== 'setup') await migrateIfPending();
  // Errors propagate so Forge retries the event (jobs decide when to stop retrying).
  await job({ ...body, jobId: event?.jobId ?? null, retryCount });
}
