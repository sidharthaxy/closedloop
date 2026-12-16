// The investigation filled in on the CAPA panel, for sites without Rovo (or a person who prefers
// it): cause category, systemic cause, SOP step and its new wording. It runs the agent's own action
// code, so the same rules apply: propose-root-cause (no blame-only cause, a systemic cause for
// operator or human error, no repeated cause after a reopen, no operator ids) and draft-sop-change
// (one step, no operator ids or internal references, no number that is not in the SOP or the
// evidence). The evidence cited is the CAPA's own: its normal and spike numbers, the step changed and
// the cause just recorded. Nothing is approved or published: a person approves the draft as usual.

import * as sqlDb from '../db/agentQueries.js';
import { CATEGORIES } from '../engine/rootCause.js';
import { evidenceId } from '../engine/evidence.js';
import { proposeRootCauseBody } from '../actions/proposeRootCause.js';
import { draftSopChangeBody } from '../actions/draftSopChange.js';
import { loadSopPage } from '../actions/getSopSteps.js';
import { findCapa } from '../actions/capaData.js';
import { workingDate } from '../actions/common.js';

// The actions' messages are written for the agent; these say the same to a person filling the form.
const FOR_PEOPLE = {
  NO_TEXT: 'Write the full new wording of the step (at least 10 characters).',
  NO_REASON: 'Say why the step changes, with the numbers behind it (at least 10 characters).',
  BAD_STEP: 'Choose the SOP step to change.',
};
const said = (r) => FOR_PEOPLE[r.error.code] ?? r.error.message;

/** What the form offers: the cause categories and the CAPA's SOP steps. */
export async function formFor(capaKey, { db = sqlDb, when = workingDate, sopPage = loadSopPage } = {}) {
  const found = await findCapa(db, capaKey, { allowClosed: false });
  if (!found.capa) return { ok: false, message: found.error.message };
  const { capa } = found;
  const { asOf } = await when();
  let steps = [];
  let sopTitle = null;
  try {
    const r = await sopPage({ capa }, { db, asOf });
    if (r.page) {
      steps = r.sop.steps.map((s) => ({ stepNo: s.stepNo, instruction: s.instruction }));
      sopTitle = r.page.title;
    }
  } catch (e) {
    console.warn(`[investigate] SOP of ${capaKey} not read: ${e.message}`);
  }
  const round = Number(capa.reopenCount ?? 0);
  const proposals = (await db.proposalsOf(capa.issueKey)) ?? [];
  const current = proposals.filter((p) => Number(p.round ?? 0) === round && p.source !== 'closed');
  return {
    ok: true,
    categories: Object.entries(CATEGORIES).map(([id, label]) => ({ id, label })),
    steps,
    sopTitle,
    causeOnRecord: current.length ? { category: current[current.length - 1].category, systemicCause: current[current.length - 1].systemicCause } : null,
  };
}

/** Records the cause (unless one for this round is on record and the person keeps it), then drafts the change. */
export async function submitForm({ capaKey, accountId, form }, deps = {}) {
  const db = deps.db ?? sqlDb;
  const propose = deps.propose ?? ((p, c) => proposeRootCauseBody(p, c, db, undefined, undefined, { via: 'panel' }));
  const draft = deps.draft ?? ((p, c) => draftSopChangeBody(p, c, { db }));
  const found = await findCapa(db, capaKey, { allowClosed: false });
  if (!found.capa) return { ok: false, message: found.error.message };
  const { capa } = found;
  const stepNo = Math.trunc(Number(form.stepNo));

  let proposalId = null;
  if (!form.keepRecordedCause) {
    const cause = await propose({
      capaKey, category: String(form.category ?? ''), systemicCause: String(form.systemicCause ?? ''), reasoning: String(form.reasoning ?? ''), stepNo,
    }, { accountId });
    if (cause.ok === false) return { ok: false, part: 'cause', message: said(cause) };
    proposalId = cause.proposalId;
  }
  const evidence = [
    ...(capa.n0 ? [evidenceId.capa(capa.issueKey, 'baseline')] : []),
    ...(capa.spikeStart ? [evidenceId.capa(capa.issueKey, 'spike'), evidenceId.shifts(capa.issueKey)] : []),
    ...(proposalId ? [evidenceId.proposal(proposalId)] : []),
  ];
  const change = await draft({
    capaKey, stepNo, newText: String(form.newText ?? ''), reason: String(form.reason ?? ''), evidenceIds: evidence,
  }, { accountId });
  if (change.ok === false) return { ok: false, part: 'change', causeSaved: Boolean(proposalId), message: said(change) };
  return { ok: true, causeSaved: Boolean(proposalId), draftId: change.draftId, stepNo };
}
