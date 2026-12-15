// Forge SQL access for M6: approving or rejecting a drafted SOP change, the follow-up after approval
// (training tasks, shift brief) and "Mark trained" on the CAPA panel. The approval service
// (src/capa/approval.js) takes this module as its `db`; tests pass an in-memory stand-in.
//
// A decision is a guarded UPDATE (WHERE status = the status it expects), so two people clicking at
// once cannot both decide the same draft: the second sees affectedRows 0.

import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';
import { sopChangeRow } from './verificationQueries.js';

export { getCapa, loadCapas } from './detectionQueries.js';
export { activeRosterByShift, allSopChanges, trainingFor } from './verificationQueries.js';
export { trainingTasksOf, insertTrainingRows, proposalsOf } from './agentQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const affected = (r) => Number(r?.rows?.affectedRows ?? 0);
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');

const CHANGE_COLUMNS = `id, capa_key, status, step_no, sop_code, new_version, published_on, page_id, before_text, after_text, reason, reason_hi,
  base_version, decided_by, decided_at, reject_reason, published_version, brief_page_id, follow_up_json, drafted_at, batch_id, demo`;

export async function getSopChange(id) {
  const r = await run(`SELECT ${CHANGE_COLUMNS} FROM sop_changes WHERE id = ?`, [id]);
  const x = r.rows[0];
  return x ? { ...sopChangeRow(x), batchId: x.batch_id ?? null, demo: x.demo === true || Number(x.demo) === 1 } : null;
}

/** Moves a change from one status to another; true if this call did it. */
export async function moveStatus(id, from, to) {
  return affected(await run('UPDATE sop_changes SET status = ? WHERE id = ? AND status = ?', [to, id, from])) === 1;
}

export async function markStale(id, accountId) {
  return affected(await run(
    "UPDATE sop_changes SET status = 'STALE', decided_by = ?, decided_at = ? WHERE id = ? AND status IN ('DRAFT', 'PUBLISHING')",
    [accountId, nowUtc(), id],
  )) === 1;
}

export async function markApproved(id, { accountId, newVersion, publishedOn, publishedVersion }) {
  return affected(await run(
    `UPDATE sop_changes SET status = 'APPROVED', decided_by = ?, decided_at = ?, new_version = ?, published_on = ?, published_version = ?
     WHERE id = ? AND status = 'PUBLISHING'`,
    [accountId, nowUtc(), newVersion, publishedOn, publishedVersion, id],
  )) === 1;
}

export async function markRejected(id, { accountId, reason }) {
  return affected(await run(
    "UPDATE sop_changes SET status = 'REJECTED', decided_by = ?, decided_at = ?, reject_reason = ? WHERE id = ? AND status = 'DRAFT'",
    [accountId, nowUtc(), reason, id],
  )) === 1;
}

export async function saveFollowUp(id, followUp, briefPageId) {
  await run('UPDATE sop_changes SET follow_up_json = ?, brief_page_id = COALESCE(?, brief_page_id) WHERE id = ?', [JSON.stringify(followUp), briefPageId ?? null, id]);
}

/**
 * Training on the new SOP version, marked on the CAPA panel: one sop_training row per operator (the
 * same table training.csv fills, so coverage and the effective date read one table). An operator
 * already recorded on this version keeps the earlier date.
 */
export async function insertSopTraining(rows) {
  for (const t of rows) {
    await run(
      `INSERT INTO sop_training (operator_id, sop_code, sop_version, completed_on, batch_id, demo, marked_by) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE operator_id = operator_id`,
      [t.operatorId, t.sopCode, t.version, t.completedOn, t.batchId ?? null, t.demo ? 1 : 0, t.markedBy ?? null],
    );
  }
}

/** The CAPA's training-task rows for these operators are done. */
export async function markTasksDone(capaKey, operatorIds, at) {
  if (!operatorIds.length) return 0;
  return affected(await run(
    `UPDATE training SET status = 'DONE', completed_at = ? WHERE capa_key = ? AND operator_id IN (${marks(operatorIds.length)})`,
    [at, capaKey, ...operatorIds],
  ));
}

/** Line and shift pairs with active operators: [{ line, shift, stations }], for the supervisor list. */
export async function rosterShifts() {
  const r = await run('SELECT DISTINCT s.code, r.shift FROM roster r JOIN stations s ON s.id = r.station_id WHERE r.active = TRUE LIMIT 2000');
  const out = new Map();
  for (const x of r.rows) {
    const line = String(x.code).split('_')[0];
    const k = `${line}|${x.shift}`;
    if (!out.has(k)) out.set(k, { line, shift: x.shift, stations: [] });
    out.get(k).stations.push(x.code);
  }
  return [...out.values()].sort((a, b) => (a.line + a.shift < b.line + b.shift ? -1 : 1));
}
