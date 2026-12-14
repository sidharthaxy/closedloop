// create-training-tasks: one Jira task per shift for the operators at the CAPA's station who are not
// yet trained on the approved SOP version. Refuses until a person has APPROVED the SOP change. The
// task lists operator ids only (they assign training; never names). Created as the user. Running it
// again returns the tasks already created.

import * as sqlDb from '../db/agentQueries.js';
import { agentJira } from '../jira/agentJira.js';
import { loadConfig } from '../jobs/detect.js';
import { getSetting } from '../db/queries.js';
import { stationLabel } from '../lib/present.js';
import { action, fail, workingDate } from './common.js';
import { capaKeyFrom } from './views.js';
import { findCapa } from './capaData.js';

/** The approved change that the training is for: the latest approved since the last reopen. */
export function approvedChange(changes, capa) {
  const mine = changes.filter((c) => c.capaKey === capa.issueKey && c.status === 'APPROVED' && c.sopCode && c.newVersion)
    .filter((c) => !capa.lastReopenOn || !c.publishedOn || c.publishedOn > capa.lastReopenOn);
  return mine[mine.length - 1] ?? null;
}

async function trainingIssueType(get = getSetting) {
  try {
    return JSON.parse((await get('setup.state')) ?? 'null')?.issueTypes?.training?.id ?? null;
  } catch (e) {
    return null;
  }
}

const t = (s) => ({ type: 'text', text: s });
const para = (s) => ({ type: 'paragraph', content: [t(s)] });

export async function createTrainingTasksBody(payload, _ctx, deps = {}) {
  const db = deps.db ?? sqlDb;
  const jira = deps.jira ?? agentJira;
  const when = deps.when ?? workingDate;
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

  const cfg = await (deps.loadConfig ?? loadConfig)();
  const typeId = await (deps.trainingIssueType ?? trainingIssueType)();
  if (!cfg.projectKey || !typeId) return fail('NEEDS_SETUP', 'The CAPA project or its Training issue type is missing: run Setup.');

  const { asOf } = await when();
  const [roster, training, existing] = await Promise.all([
    db.activeRosterByShift(capa.stationId), db.trainingOf(change.sopCode, asOf), db.trainingTasksOf(capa.issueKey),
  ]);
  const trained = new Set(training.filter((x) => x.version >= change.newVersion).map((x) => x.operatorId));
  const tasks = [];
  for (const [shift, ops] of [...roster.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const have = existing.find((e) => e.shift === shift && e.taskKey);
    const todo = ops.filter((o) => !trained.has(o));
    if (have) { tasks.push({ shift, taskKey: have.taskKey, operators: existing.filter((e) => e.shift === shift).length, created: false }); continue; }
    if (!todo.length) { tasks.push({ shift, taskKey: null, operators: 0, created: false, note: 'Everyone on this shift is already trained on this version.' }); continue; }
    const sop = `${change.sopCode} v${change.newVersion}`;
    const issue = await jira.createIssue({
      projectKey: cfg.projectKey,
      issueTypeId: typeId,
      summary: `Train shift ${shift} on ${sop} step ${change.stepNo} (${capa.issueKey})`,
      description: {
        type: 'doc',
        version: 1,
        content: [
          para(`${stationLabel(capa.stationCode)}, shift ${shift}: train ${todo.length} operator(s) on ${sop}, step ${change.stepNo}, for ${capa.issueKey}.`),
          para(`Operator ids: ${todo.join(', ')}.`),
          para('Record completion in the training records (training.csv on the ClosedLoop Data tab). The verification clock starts when 90% of the shift is trained.'),
        ],
      },
    });
    await db.insertTrainingRows(capa.issueKey, shift, issue.key, todo);
    tasks.push({ shift, taskKey: issue.key, operators: todo.length, created: true });
  }
  return {
    capaKey: capa.issueKey,
    sop: { code: change.sopCode, version: change.newVersion, stepNo: change.stepNo, approved: true },
    tasks,
    note: 'Tasks list operator ids only. Nothing was closed or approved.',
  };
}

export const createTrainingTasks = action('create-training-tasks', (p, c) => createTrainingTasksBody(p, c));
