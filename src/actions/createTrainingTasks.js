// create-training-tasks: the Jira training tasks for a CAPA's approved SOP change, one per shift with
// operators still to train (operator ids only, never names). Refuses until a person has APPROVED the
// change. Approving already creates them (src/capa/approval.js); this returns them, and creates any
// the approval could not, as the user.

import * as sqlDb from '../db/agentQueries.js';
import { approvedChange, followUpApproval } from '../capa/approval.js';
import { action, fail } from './common.js';
import { capaKeyFrom } from './views.js';
import { findCapa } from './capaData.js';

export { approvedChange };

export async function createTrainingTasksBody(payload, _ctx, deps = {}) {
  const db = deps.db ?? sqlDb;
  const found = await findCapa(db, capaKeyFrom(payload), { allowClosed: false });
  if (!found.capa) return found;
  const { capa } = found;
  const changes = (await db.allSopChanges()).filter((c) => c.capaKey === capa.issueKey);
  const change = approvedChange(changes, capa);
  if (!change) {
    const draft = [...changes].reverse().find((c) => c.status === 'DRAFT');
    return fail('SOP_CHANGE_NOT_APPROVED',
      draft
        ? `The change to SOP step ${draft.stepNo} for ${capa.issueKey} is a draft. A person must approve it on the CAPA before training tasks are created.`
        : `${capa.issueKey} has no approved SOP change. Draft one with draft-sop-change; training follows a person's approval.`,
      { draftStatus: draft ? 'DRAFT' : 'NONE' });
  }
  // The same code the Approve button runs: it already made the tasks unless something failed, and
  // then this finishes only what is missing.
  const approval = deps.approval ?? (await import('../capa/approvalDeps.js')).approvalDeps();
  const r = await followUpApproval({ capaKey: capa.issueKey, changeId: change.id }, approval);
  if (r.ok === false) return fail(r.code, r.message);
  return {
    capaKey: capa.issueKey,
    sop: { code: change.sopCode, version: change.newVersion, stepNo: change.stepNo, approved: true },
    tasks: r.tasks.map((x) => ({ shift: x.shift, taskKey: x.key, operators: x.operators, assignedTo: x.assignee ?? null, note: x.note ?? null })),
    shiftBrief: r.brief ? { pageId: r.brief.id, title: r.brief.title, status: 'PUBLISHED' } : null,
    problems: r.errors,
    note: 'Tasks list operator ids only and were created when a person approved the change. Nothing was closed or approved by the agent.',
  };
}

export const createTrainingTasks = action('create-training-tasks', (p, c) => createTrainingTasksBody(p, c));
