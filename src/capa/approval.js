// M6: what happens when a person decides on a drafted SOP change on the CAPA panel. Run by the
// panel's resolvers as that user (api.asUser for Jira and Confluence): the agent never gets here.
//
//   approveSopChange  re-reads the SOP page. A different page version than the draft was made
//                     from marks the draft STALE. Otherwise it changes only that step's row (and
//                     the Version row), publishes the next page version with the message
//                     "ClosedLoop <CAPA>, approved by <name>", records APPROVED with the new SOP
//                     version, then runs the follow-up.
//   followUpApproval  moves the CAPA To Do -> In Progress (on a person's click only; a failure is
//                     saved with its reason for the panel), one Training task per shift with
//                     operators still to train (assigned to the shift's supervisor, operator ids
//                     only, linked to the CAPA) and one published shift brief (English, Hindi in an
//                     expand section) under "Shift briefs". Idempotent: what was done is stored on
//                     the change, so "Retry" finishes only what is missing.
//   assignWaitingTasks  after a supervisor is set on Setup, assigns the tasks made without one.
//   rejectSopChange   needs a reason; REJECTED with it, the CAPA is back to Investigating and the
//                     agent reads the reason in get-capa-evidence.
//   markTrained       writes sop_training rows for the new version (the table coverage and the
//                     effective date read). At 90% of the CAPA's shift it queues verification for
//                     the working date, which sets the effective date and starts the proof clock.

import { userError, userMessage } from '../lib/plainError.js';
import { readSop, replaceStep, setSopVersion } from '../confluence/sopTable.js';
import { bilingualBrief } from '../confluence/brief.js';
import { mentionsOperatorId } from '../engine/rootCause.js';
import { isoWeek, stationLabel, timesNormal } from '../lib/present.js';
import { coverage, per100 } from '../actions/views.js';

export const STALE_MESSAGE = 'The SOP changed since this was drafted. Ask the agent to redraft.';
export const STATUS_NOT_MOVED = 'Jira status couldn\'t be moved to In Progress';
export const THRESHOLD_PCT = 90;
export const SUPERVISORS_KEY = 'supervisors';

const err = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const t = (s, marks) => ({ type: 'text', text: s, ...(marks ? { marks } : {}) });
const para = (...c) => ({ type: 'paragraph', content: c });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const sorted = (m) => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

/** "L2_S35" + "B" -> "L2|B": supervisors are set per line and shift. */
export const supervisorKey = (stationCode, shift) => `${String(stationCode ?? '').split('_')[0]}|${shift}`;

/** Required trained operators for the threshold (integer maths, as effectiveDateFor). */
export const required = (active) => Math.ceil((active * THRESHOLD_PCT) / 100);

export async function readSupervisors(get) {
  try { return JSON.parse((await get(SUPERVISORS_KEY)) ?? '{}') ?? {}; } catch (e) { return {}; }
}

/** The change being decided, checked against the CAPA the panel is open on. */
async function load(db, capaKey, changeId) {
  const capa = await db.getCapa(capaKey);
  if (!capa) return err('UNKNOWN_CAPA', `${capaKey} is not a ClosedLoop CAPA.`);
  if (['UNDONE', 'DELETED'].includes(capa.stage)) return err('CAPA_REMOVED', `${capaKey} was removed (its import was undone).`);
  const change = changeId ? await db.getSopChange(String(changeId)) : null;
  if (!change || change.capaKey !== capaKey) return err('UNKNOWN_CHANGE', `That SOP change does not belong to ${capaKey}. Refresh the panel.`);
  return { capa, change };
}

const NOT_DRAFT = {
  APPROVED: 'This change was already approved and published.',
  REJECTED: 'This change was already rejected.',
  STALE: STALE_MESSAGE,
  SUPERSEDED: 'The agent drafted a newer change since: the panel now shows it.',
  PUBLISHING: 'Someone is approving this change right now. The panel shows the result when it is published.',
};

/** The latest approved change since the last reopen (the one training is for). */
export function approvedChange(changes, capa) {
  const mine = changes.filter((c) => c.capaKey === capa.issueKey && c.status === 'APPROVED' && c.sopCode && c.newVersion)
    .filter((c) => !capa.lastReopenOn || !c.publishedOn || c.publishedOn > capa.lastReopenOn);
  return mine[mine.length - 1] ?? null;
}

async function bestEffort(warnings, what, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn(`[approval] ${what}: ${e.message}`);
    warnings.push(`${what}: ${userMessage(e, what.toLowerCase())}`);
    return null;
  }
}

// ---------- approve ----------

export async function approveSopChange({ capaKey, changeId, accountId }, deps) {
  const { db, confluence, jira, when } = deps;
  const loaded = await load(db, capaKey, changeId);
  if (!loaded.capa) return loaded;
  const { capa, change } = loaded;
  if (change.status !== 'DRAFT') return err('NOT_A_DRAFT', NOT_DRAFT[change.status] ?? `This change is ${change.status}.`, { status: change.status });

  const page = await confluence.readPage(change.pageId);
  if (!page) {
    await db.markStale(change.id, accountId);
    return { ok: true, stale: true, message: 'The SOP page no longer exists in Confluence (or you cannot see it). Ask the agent to redraft.' };
  }
  if (page.version !== change.baseVersion) {
    await db.markStale(change.id, accountId);
    await bestEffort([], 'stale comment', () => jira.addComment(capaKey, doc(para(t(
      `The drafted change to ${change.sopCode} step ${change.stepNo} was not published: the SOP page is at version ${page.version} in Confluence, `
      + `the draft was made from version ${change.baseVersion}. ${STALE_MESSAGE}`,
    )))));
    return { ok: true, stale: true, message: STALE_MESSAGE, pageVersion: page.version, baseVersion: change.baseVersion };
  }

  const { asOf } = await when();
  const sop = readSop(page.storage);
  const edited = replaceStep(page.storage, change.stepNo, change.afterText);
  if (edited.error) {
    await db.markStale(change.id, accountId);
    return { ok: true, stale: true, message: `${edited.error} ${STALE_MESSAGE}` };
  }
  const known = sop.details.version ?? Math.max(0, ...(await db.trainingFor(change.sopCode, asOf)).map((x) => x.version));
  const newVersion = known + 1;
  const storage = setSopVersion(edited.storage, newVersion).storage;

  if (!(await db.moveStatus(change.id, 'DRAFT', 'PUBLISHING'))) {
    const now = await db.getSopChange(change.id);
    return err('NOT_A_DRAFT', NOT_DRAFT[now?.status] ?? 'This change was already decided.', { status: now?.status });
  }
  let published;
  let name;
  try {
    name = (await jira.myself()).displayName ?? 'a ClosedLoop user';
    published = await confluence.updatePage({
      id: page.id, title: page.title, storage, version: page.version + 1, message: `ClosedLoop ${capaKey}, approved by ${name}`,
    });
  } catch (e) {
    if (e.status === 409) {
      await db.markStale(change.id, accountId);
      return { ok: true, stale: true, message: STALE_MESSAGE };
    }
    await db.moveStatus(change.id, 'PUBLISHING', 'DRAFT');
    throw e;
  }
  await db.markApproved(change.id, { accountId, newVersion, publishedOn: asOf, publishedVersion: published.version });

  const warnings = [];
  const sopName = `${change.sopCode} v${newVersion}`;
  await bestEffort(warnings, 'Jira comment', () => jira.addComment(capaKey, doc(
    para(t(`${sopName} published in Confluence`, [{ type: 'strong' }]), t(` (step ${change.stepNo} changed), approved by ${name}.`)),
    para(t(`Now: ${change.afterText}`)),
    para(t(`The proof clock starts when ${sopName} is live and ${THRESHOLD_PCT}% of shift ${capa.shift} is trained on it.`)),
  )));
  await bestEffort(warnings, 'CAPA property', () => jira.mergeProperty(capaKey, {
    sopChange: { status: 'APPROVED', sopCode: change.sopCode, version: newVersion, stepNo: change.stepNo, publishedOn: asOf },
  }));
  const followUp = await followUpApproval({ capaKey, changeId: change.id, accountId, moveStatus: true }, deps);
  return {
    ok: true, approved: true, sop: { code: change.sopCode, version: newVersion, pageId: page.id, pageVersion: published.version },
    message: `Published as ${sopName}.`, warnings, followUp,
  };
}

// ---------- follow-up: training tasks and the shift brief ----------

export async function followUpApproval({ capaKey, changeId, moveStatus = false }, deps) {
  const { db, confluence, jira, when, space, config, getSetting } = deps;
  const loaded = await load(db, capaKey, changeId);
  if (!loaded.capa) return loaded;
  const { capa, change } = loaded;
  if (change.status !== 'APPROVED') return err('NOT_APPROVED', 'Training tasks and the shift brief follow an approved change.');

  const { asOf } = await when();
  const done = change.followUp ?? {};
  const out = { statusMoved: Boolean(done.statusMoved), tasks: [...(done.tasks ?? [])], brief: done.brief ?? null, errors: [] };
  const save = () => db.saveFollowUp(change.id, { ...out, at: new Date().toISOString() }, out.brief?.id ?? null);

  // The CAPA goes to In Progress (Fixing) once, and only from To Do: a retry never moves it back.
  // Only on a person's click (Approve, Retry); the agent's create-training-tasks never moves an issue.
  if (moveStatus && !out.statusMoved) {
    try {
      await jira.transitionToCategory(capaKey, 'indeterminate', { onlyFrom: 'new' });
      out.statusMoved = true;
    } catch (e) {
      console.warn(`[approval] ${capaKey} status: ${e.message}`);
      out.errors.push(`${STATUS_NOT_MOVED}: ${userMessage(e, 'moving the CAPA to In Progress')}`);
    }
  } else if (!out.statusMoved) {
    // Not this caller's to move: keep the last reason on show until a person's Retry moves it.
    out.errors.push(...(done.errors ?? []).filter((x) => x.startsWith(STATUS_NOT_MOVED)));
  }
  const { projectKey, trainingTypeId } = await config();
  const supervisors = await readSupervisors(getSetting);
  const [roster, training] = await Promise.all([db.activeRosterByShift(capa.stationId), db.trainingFor(change.sopCode, asOf)]);
  const trained = new Set(training.filter((x) => x.version >= change.newVersion).map((x) => x.operatorId));
  const sopName = `${change.sopCode} v${change.newVersion}`;
  const signOff = [];

  for (const [shift, ops] of sorted(roster)) {
    const todo = ops.filter((o) => !trained.has(o)).sort();
    signOff.push(...todo.map((operatorId) => ({ shift, operatorId })));
    if (out.tasks.some((x) => x.shift === shift)) continue;
    if (!todo.length) { out.tasks.push({ shift, key: null, operators: 0, note: 'Everyone on this shift is already trained on this version.' }); continue; }
    if (!projectKey || !trainingTypeId) { out.errors.push('Training tasks: the CAPA project or its Training issue type is missing. Run Setup.'); break; }
    const sup = supervisors[supervisorKey(capa.stationCode, shift)] ?? null;
    const fields = {
      projectKey, issueTypeId: trainingTypeId,
      summary: `Train shift ${shift} on ${sopName} step ${change.stepNo} (${capaKey})`,
      description: doc(
        para(t(`${stationLabel(capa.stationCode)}, shift ${shift}: train ${todo.length} operator(s) on ${sopName}, step ${change.stepNo}, for ${capaKey}.`)),
        para(t('New step: '), t(change.afterText)),
        para(t(`Operator ids: ${todo.join(', ')}.`)),
        para(t(`Mark each operator trained on the ClosedLoop panel of ${capaKey}. The proof clock starts at ${THRESHOLD_PCT}% of shift ${capa.shift}.`)),
      ),
    };
    try {
      let issue;
      let assigned = Boolean(sup);
      try {
        issue = await jira.createIssue({ ...fields, assigneeId: sup?.accountId ?? null });
      } catch (e) {
        if (!sup || e.status !== 400) throw e;
        issue = await jira.createIssue(fields); // the supervisor cannot be assigned in this project
        assigned = false;
      }
      const linked = (await bestEffort(out.errors, `Link ${issue.key} to ${capaKey}`, () => jira.linkIssues(issue.key, capaKey))) === true;
      await db.insertTrainingRows(capaKey, shift, issue.key, todo, { batchId: change.batchId ?? capa.batchId ?? null, demo: change.demo || capa.demo });
      out.tasks.push({
        shift, key: issue.key, operators: todo.length, linked,
        assignee: assigned ? sup.displayName ?? 'the shift supervisor' : null,
        noSupervisor: !sup,
        note: assigned ? null : sup ? `Not assigned: ${sup.displayName ?? 'the supervisor'} cannot be assigned in this project.` : noSupervisorNote(shift),
      });
    } catch (e) {
      out.errors.push(`Training task for shift ${shift}: ${userMessage(e, 'creating the training task')}`);
    }
    await save();
  }

  if (!out.brief?.id) {
    try {
      const qms = await space();
      if (!qms?.briefsPageId) throw userError('the "Shift briefs" page is not set up: run Setup');
      const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
      const spikeWeeks = capa.spikeEnd && capa.spikeEnd !== capa.spikeStart ? `${isoWeek(capa.spikeStart)}–${isoWeek(capa.spikeEnd)}` : String(isoWeek(capa.spikeStart));
      const brief = bilingualBrief({
        capaKey, sopCode: change.sopCode, version: change.newVersion, stepNo: change.stepNo,
        where: stationLabel(capa.stationCode), shift: capa.shift,
        spike: per100(capa.spikeX, capa.spikeN) ?? '–', normal: p0 === null ? '–' : per100(capa.x0, capa.n0), times: timesNormal(capa.ps, p0) ?? '–',
        spikeWeeks, before: change.beforeText, after: change.afterText, reason: change.reason, reasonHi: change.reasonHi ?? null,
        coverage: coverage({ roster, training, version: change.newVersion, capaKey }), signOff,
      });
      const page = (await confluence.findPageByTitle(qms.spaceId, brief.title))
        ?? await confluence.createPage({ spaceId: qms.spaceId, parentId: qms.briefsPageId, title: brief.title, storage: brief.storage });
      out.brief = { id: page.id, title: brief.title };
    } catch (e) {
      out.errors.push(`Shift brief: ${userMessage(e, 'writing the shift brief')}`);
    }
  }
  await save();
  return { ok: true, ...out };
}

// ---------- a supervisor set later ----------

/** The task note when a shift has no supervisor (the panel links "Setup"). */
export const noSupervisorNote = (shift) => `No supervisor for Shift ${shift}. Set one in Setup to assign this task.`;

/**
 * After a shift supervisor is set on Setup: assigns that line and shift's training tasks that were
 * created without one, and records it on each change's follow-up. Returns the task keys assigned.
 */
export async function assignWaitingTasks({ key, supervisor }, { db, jira }) {
  if (!supervisor?.accountId) return { assigned: [], errors: [] };
  const assigned = [];
  const errors = [];
  const capas = new Map();
  for (const change of await db.allSopChanges()) {
    const tasks = change.followUp?.tasks ?? [];
    if (change.status !== 'APPROVED' || !tasks.some((x) => x.key && !x.assignee)) continue;
    if (!capas.has(change.capaKey)) capas.set(change.capaKey, await db.getCapa(change.capaKey));
    const capa = capas.get(change.capaKey);
    if (!capa) continue;
    let changed = false;
    const next = [];
    for (const x of tasks) {
      if (!x.key || x.assignee || supervisorKey(capa.stationCode, x.shift) !== key) { next.push(x); continue; }
      try {
        await jira.assignIssue(x.key, supervisor.accountId);
        next.push({ ...x, assignee: supervisor.displayName ?? 'the shift supervisor', noSupervisor: false, note: null });
        assigned.push(x.key);
        changed = true;
      } catch (e) {
        errors.push(`${x.key}: ${userMessage(e, 'assigning the training task')}`);
        next.push(x);
      }
    }
    if (changed) await db.saveFollowUp(change.id, { ...change.followUp, tasks: next }, change.followUp?.brief?.id ?? change.briefPageId ?? null);
  }
  return { assigned, errors };
}

// ---------- reject ----------

export async function rejectSopChange({ capaKey, changeId, accountId, reason }, deps) {
  const { db, jira } = deps;
  const why = String(reason ?? '').trim();
  if (why.length < 10) return err('NO_REASON', 'Say why in a sentence: the agent reads it when it redrafts.');
  if (why.length > 1000) return err('TOO_LONG', 'Keep the reason under 1,000 characters.');
  if (mentionsOperatorId(why)) return err('NAMES_A_PERSON', 'Name the step or the station, not an operator.');
  const loaded = await load(db, capaKey, changeId);
  if (!loaded.capa) return loaded;
  const { change } = loaded;
  if (change.status !== 'DRAFT' || !(await db.markRejected(change.id, { accountId, reason: why }))) {
    const now = change.status === 'DRAFT' ? await db.getSopChange(change.id) : change;
    return err('NOT_A_DRAFT', NOT_DRAFT[now?.status] ?? 'This change was already decided.', { status: now?.status });
  }
  const warnings = [];
  const name = (await bestEffort(warnings, 'your name', () => jira.myself()))?.displayName ?? 'a ClosedLoop user';
  await bestEffort(warnings, 'Jira comment', () => jira.addComment(capaKey, doc(
    para(t(`Change to ${change.sopCode} step ${change.stepNo} rejected`, [{ type: 'strong' }]), t(` by ${name}.`)),
    para(t(`Reason: ${why}`)),
    para(t('The CAPA is back to Investigating. The SOP is unchanged; ask the ClosedLoop agent to redraft with this reason.')),
  )));
  await bestEffort(warnings, 'CAPA property', () => jira.mergeProperty(capaKey, { sopChange: { status: 'REJECTED', stepNo: change.stepNo, reason: why } }));
  return { ok: true, rejected: true, message: 'Rejected. The CAPA is back to Investigating.', warnings };
}

// ---------- mark trained ----------

export async function markTrained({ capaKey, shift, operatorIds, accountId }, deps) {
  const { db, jira, when, getSetting, verify } = deps;
  const capa = await db.getCapa(capaKey);
  if (!capa) return err('UNKNOWN_CAPA', `${capaKey} is not a ClosedLoop CAPA.`);
  const change = approvedChange(await db.allSopChanges(), capa);
  if (!change) return err('NOT_APPROVED', 'Training is marked on the new SOP version, after a person approves the change.');
  const ids = [...new Set((Array.isArray(operatorIds) ? operatorIds : []).map(String))].slice(0, 500);
  if (!ids.length) return err('NONE_SELECTED', 'Pick the operators who were trained.');
  const sup = (await readSupervisors(getSetting))[supervisorKey(capa.stationCode, shift)] ?? null;
  if (sup && sup.accountId !== accountId) {
    return err('NOT_SUPERVISOR', `Only shift ${shift}'s supervisor (${sup.displayName ?? 'set on the Setup tab'}) can mark training for this shift.`);
  }
  const ops = (await db.activeRosterByShift(capa.stationId)).get(shift) ?? [];
  const unknown = ids.filter((o) => !ops.includes(o));
  if (unknown.length) return err('NOT_ON_ROSTER', `${unknown.length} of those operators are not active on shift ${shift} at this station. Refresh the panel.`);
  const { asOf } = await when();
  if (change.publishedOn && asOf < change.publishedOn) {
    return err('BEFORE_PUBLISHED', `${change.sopCode} v${change.newVersion} was published on ${change.publishedOn}; the working date is ${asOf}. Move the date forward first.`);
  }

  await db.insertSopTraining(ids.map((operatorId) => ({
    operatorId, sopCode: change.sopCode, version: change.newVersion, completedOn: asOf,
    batchId: change.batchId ?? capa.batchId ?? null, demo: Boolean(change.demo || capa.demo), markedBy: accountId,
  })));
  await db.markTasksDone(capaKey, ids, new Date().toISOString().slice(0, 19).replace('T', ' '));

  const trained = new Set((await db.trainingFor(change.sopCode, asOf)).filter((x) => x.version >= change.newVersion).map((x) => x.operatorId));
  const count = ops.filter((o) => trained.has(o)).length;
  const need = required(ops.length);
  const warnings = [];
  const task = (change.followUp?.tasks ?? []).find((x) => x.shift === shift && x.key);
  if (task && count === ops.length) await bestEffort(warnings, `${task.key} couldn't be moved to Done`, () => jira.transitionToCategory(task.key, 'done'));

  const reached = shift === capa.shift && count >= need;
  if (reached) await verify(asOf);
  return {
    ok: true, shift, trained: count, active: ops.length, pct: ops.length ? Math.round((100 * count) / ops.length) : 0, required: need,
    clockStarting: reached,
    message: reached
      ? `Shift ${shift} reached ${THRESHOLD_PCT}% on ${change.sopCode} v${change.newVersion}: ClosedLoop is setting the effective date and starting the proof clock.`
      : `${count} of ${ops.length} on shift ${shift} trained on ${change.sopCode} v${change.newVersion}.`,
    warnings,
  };
}
