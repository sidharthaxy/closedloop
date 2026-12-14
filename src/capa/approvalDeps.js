// The real dependencies of the approval service (src/capa/approval.js): Forge SQL, Confluence and
// Jira as the user who clicked, the working date, and the verification run. Tests pass fakes instead.

import * as db from '../db/approvalQueries.js';
import { getSetting } from '../db/queries.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { agentJira } from '../jira/agentJira.js';
import { loadConfig } from '../jobs/detect.js';
import { runVerification } from '../jobs/verify.js';
import { workingDate } from '../actions/common.js';

async function config() {
  const cfg = await loadConfig();
  let state = null;
  try { state = JSON.parse((await getSetting('setup.state')) ?? 'null'); } catch (e) { state = null; }
  return { projectKey: cfg.projectKey, trainingTypeId: state?.issueTypes?.training?.id ?? null };
}

export const approvalDeps = () => ({
  db,
  confluence: sopClient,
  jira: agentJira,
  space: qmsSpace,
  when: workingDate,
  config,
  getSetting,
  verify: (asOf) => runVerification(asOf, { reason: 'trained' }),
});
