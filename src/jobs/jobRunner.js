// Async event consumer for the closedloop-jobs queue (@forge/events v2: the handler receives
// the event directly; the data pushed is on event.body).

import { Queue } from '@forge/events';
import { runSetupJob } from './runSetup.js';

export const JOB_QUEUE_KEY = 'closedloop-jobs';

const JOBS = {
  setup: runSetupJob,
};

// Jobs that must never run two at a time on one installation. Two setup jobs started together
// both ran migrationRunner and double-recorded migrations, so setup is limited to one at a time
// with the queue's concurrency control (async events API: push({ body, concurrency: { key, limit } })).
const SINGLE_FLIGHT = new Set(['setup']);

/** Pushes one job onto the queue and returns its Forge job id. */
export async function enqueueJob(type, data = {}) {
  if (!JOBS[type]) throw new Error(`Unknown job type: ${type}`);
  const queue = new Queue({ key: JOB_QUEUE_KEY });
  const event = { body: { type, ...data } };
  if (SINGLE_FLIGHT.has(type)) event.concurrency = { key: type, limit: 1 };
  const { jobId } = await queue.push(event);
  return jobId;
}

export async function jobRunner(event) {
  const body = event?.body ?? {};
  const job = JOBS[body.type];
  if (!job) {
    console.error(`[jobs] unknown job type ${JSON.stringify(body.type)}`);
    return;
  }
  // Errors propagate so Forge retries the event.
  await job({ ...body, jobId: event?.jobId ?? null });
}
