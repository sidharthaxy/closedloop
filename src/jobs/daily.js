// Daily scheduled trigger (M7): verification and detection as of the working date, which is
// settings.simDate while the time slider has set one, otherwise today. Runs without a user, so
// the jobs it queues call Jira as the app.

import { getAsOf } from '../lib/asOf.js';
import { deleteStaleReceiving } from '../db/importQueries.js';
import { enqueueJob } from './jobRunner.js';
import { ensureSchema } from '../db/schema.js';
import { runVerification } from './verify.js';

const STALE_UPLOAD_MS = 24 * 3600_000;

/** Uploads abandoned mid-way (still RECEIVING, untouched for 24 hours, by the real clock): removed. */
export async function cleanStaleUploads({ now = () => new Date(), deleteStale = deleteStaleReceiving } = {}) {
  const before = new Date(now().getTime() - STALE_UPLOAD_MS).toISOString().slice(0, 19).replace('T', ' ');
  const ids = await deleteStale(before);
  if (ids.length) console.log(`[daily] removed ${ids.length} upload(s) abandoned before ${before}: ${ids.join(', ')}`);
  return { before, ids };
}

export async function onDaily({ ensure = ensureSchema } = {}) {
  // An upgrade that added tables: queue the update and skip today's checks (tomorrow's run does them).
  const schema = await ensure({ enqueue: enqueueJob, reason: 'daily' });
  if (!schema.ready) {
    console.log(`[daily] database update queued (${schema.pending.length} pending); checks skipped today`);
    return { skipped: true };
  }
  try {
    await cleanStaleUploads();
  } catch (e) {
    console.error(`[daily] stale uploads not cleaned: ${e.message}`);
  }
  const asOf = await getAsOf();
  try {
    await runVerification(asOf, { reason: 'daily' });
  } catch (e) {
    console.error(`[daily] verification not started: ${e.message}`);
  }
  await enqueueJob('detect', { reason: 'daily' });
  console.log(`[daily] queued verification and detection as of ${asOf}`);
}
