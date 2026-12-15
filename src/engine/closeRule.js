// "Systemic cause required" (M9): when may a CAPA move to Done? Pure: no Forge imports.
//
// A CAPA closes only with proof or with a manager's written decision:
//   FIXED    its latest verdict is FIXED (day 90, against the pre-spike baseline), or
//   MANAGER  a project administrator closes it without proof, with a systemic root cause recorded
//            for the current round and a written reason for closing without proof.
// "Operator error" alone never qualifies: a cause whose text only blames a person (or has no
// system element) is not systemic, whatever its category. Training tasks are not CAPAs: not covered.
//
// The same rule is enforced three times: in the CAPA panel's Close button (this module), in Jira's
// own workflow (the jira:workflowValidator expression in manifest.yml, reading the closedloop issue
// property that the app writes from this module's result), and by the daily check, which flags any
// CAPA in Done that has neither a FIXED verdict nor a manager close recorded in SQL.

import { blameOnly, blames, mentionsOperatorId } from './rootCause.js';

export const MIN_REASON = 30;
export const CLOSED_STAGES = new Set(['CLOSED', 'CLOSED_MANUAL']);

/** The root cause recorded for the CAPA's current round: the agent's latest proposal of that round,
 *  else (first round only) the cause recorded on the CAPA itself. { category, systemicCause, source } or null. */
export function currentCause(capa, proposals = []) {
  const round = Number(capa?.reopenCount ?? 0);
  const mine = proposals.filter((p) => Number(p.round ?? 0) === round);
  const p = mine[mine.length - 1];
  if (p) return { category: p.category, systemicCause: p.systemicCause ?? null, source: 'proposal', id: p.id ?? null };
  if (round === 0 && capa?.rootCauseCategory) return { category: capa.rootCauseCategory, systemicCause: capa.systemicCause ?? null, source: 'capa' };
  return null;
}

/** True when a cause names a system element and does not only blame a person. */
export const isSystemic = (cause) => Boolean(cause?.systemicCause) && !blameOnly(cause.systemicCause);

/** The latest verdict (by date, then checkpoint) or null. */
export function latestVerdict(verdicts = []) {
  return [...verdicts].sort((a, b) => (a.asOf === b.asOf ? a.checkpoint - b.checkpoint : a.asOf < b.asOf ? -1 : 1)).pop() ?? null;
}

/**
 * May this CAPA close now? Returns
 *   { fixed, cause, systemic, manager: { allowed, problems[] } }
 * fixed: the latest verdict is FIXED (any user may close it; the app closes it itself).
 * manager.allowed: a manager close is possible with this reason (problems say what is missing).
 */
export function closeCheck({ capa, verdicts = [], proposals = [], isManager = false, reason = '' }) {
  const last = latestVerdict(verdicts);
  const fixed = last?.verdict === 'FIXED';
  const cause = currentCause(capa, proposals);
  const systemic = isSystemic(cause);
  const problems = [];
  const text = String(reason ?? '').trim();
  if (CLOSED_STAGES.has(capa?.stage)) problems.push('This CAPA is already closed.');
  if (!isManager) problems.push('Only a project or Jira administrator can close a CAPA without proof.');
  if (!cause && Number(capa?.reopenCount ?? 0) > 0) problems.push('This CAPA reopened, so the cause recorded before did not hold. Ask the ClosedLoop agent for a new root cause first.');
  else if (!cause) problems.push('No root cause is recorded for this CAPA yet. Ask the ClosedLoop agent to propose one first.');
  else if (!systemic) problems.push('The recorded root cause only blames a person ("operator error"). A CAPA needs a systemic cause: what in the SOP, training, equipment or organisation let it happen.');
  if (text.length < MIN_REASON) problems.push(`Write why you are closing without proof (at least ${MIN_REASON} characters).`);
  else if (blames(text)) problems.push('The reason blames a person. Say why the data cannot prove the fix (for example, the station was removed).');
  if (mentionsOperatorId(text)) problems.push('Leave operator ids out of the reason.');
  return { fixed, lastVerdict: last, cause, systemic, manager: { allowed: problems.length === 0, problems } };
}

/** The closedloop issue property the workflow validator reads for a manager close. */
export const managerClosure = ({ cause, reason, accountId, on }) => ({
  basis: 'MANAGER', systemic: true, category: cause.category, reason: String(reason).trim(), by: accountId, on,
});

/**
 * The daily check: CAPAs in Jira's Done category that have neither proof nor a manager decision.
 * done: [{ key }] from Jira; capas, verdicts (all), closures ({ capaKey, basis, round }) from SQL; a
 * manager close counts only for the round it was made in (a later reopen needs a new decision).
 * Returns [{ key, why }] (why: 'NO_CAPA_ROW' | 'NO_PROOF').
 */
export function unprovenClosures({ done = [], capas = [], verdictsByKey = new Map(), closures = [] }) {
  const out = [];
  for (const { key } of done) {
    const capa = capas.find((c) => c.issueKey === key);
    if (!capa) { out.push({ key, why: 'NO_CAPA_ROW' }); continue; }
    if (['UNDONE', 'DELETED'].includes(capa.stage)) continue;
    if (latestVerdict(verdictsByKey.get(key) ?? [])?.verdict === 'FIXED') continue;
    const round = Number(capa.reopenCount ?? 0);
    if (closures.some((c) => c.capaKey === key && c.basis === 'MANAGER' && Number(c.round ?? 0) === round)) continue;
    out.push({ key, why: 'NO_PROOF' });
  }
  return out;
}
