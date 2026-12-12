// Daily scheduled trigger (M7): verification and detection as of the working date, which is
// settings.simDate while the time slider has set one, otherwise today. Runs without a user, so
// the jobs it queues call Jira as the app.

import { getAsOf } from '../lib/asOf.js';
import { enqueueJob } from './jobRunner.js';
import { runVerification } from './verify.js';

export async function onDaily() {
  const asOf = await getAsOf();
  try {
    await runVerification(asOf, { reason: 'daily' });
  } catch (e) {
    console.error(`[daily] verification not started: ${e.message}`);
  }
  await enqueueJob('detect', { reason: 'daily' });
  console.log(`[daily] queued verification and detection as of ${asOf}`);
}
