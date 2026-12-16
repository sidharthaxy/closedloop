// Install and upgrade trigger (avi:forge:installed:app, avi:forge:upgraded:app): queue the setup
// job so a fresh install has its tables without anyone pressing "Run setup". The trigger itself only
// queues; migrations can take longer than a trigger may run. Upgrade events come only with a new
// major version, so every other entry point checks for pending migrations too (src/db/schema.js).

import { enqueueJob } from './jobRunner.js';

export async function onLifecycle(event) {
  const jobId = await enqueueJob('setup', { reason: 'lifecycle' });
  console.log(`[lifecycle] app ${event?.app?.version ?? '?'} installation ${event?.id ?? '?'}: setup job ${jobId} queued`);
}
