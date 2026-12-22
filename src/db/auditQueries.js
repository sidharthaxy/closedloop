// Forge SQL for M9: closures (FIXED or a manager's close without proof), their audit pack pages,
// and what an audit pack reads. Every query is keyed by CAPA or bounded by a LIMIT.

import { sql } from '@forge/sql';
import { isoDate, nowUtc } from './importQueries.js';

export { getCapa, loadCapas } from './detectionQueries.js';
export { verdictsOf, proposalsOf } from './agentQueries.js';
export { allSopChanges, activeRosterByShift } from './verificationQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const date = (v) => (v === null || v === undefined ? null : isoDate(v));
const bool = (v) => v === true || Number(v) === 1;

const COLUMNS = `id, capa_key, round, basis, decided_on, decided_by, reason, cause_category, systemic_cause, status, page_id,
  page_title, error, simulated, batch_id, demo, created_at`;

const closureRow = (x) => ({
  id: x.id, capaKey: x.capa_key, round: Number(x.round), basis: x.basis, decidedOn: date(x.decided_on), decidedBy: x.decided_by ?? null,
  reason: x.reason ?? null, causeCategory: x.cause_category ?? null, systemicCause: x.systemic_cause ?? null, status: x.status,
  pageId: x.page_id ?? null, pageTitle: x.page_title ?? null, error: x.error ?? null, simulated: bool(x.simulated),
  batchId: x.batch_id ?? null, demo: bool(x.demo), createdAt: String(x.created_at),
});

/** Records a closure (the audit pack page follows: status PENDING). Same id twice is a no-op. */
export async function insertClosure(c) {
  await run(
    `INSERT INTO audit_packs (id, capa_key, round, basis, decided_on, decided_by, reason, cause_category, systemic_cause, status,
       simulated, batch_id, demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [c.id, c.capaKey, c.round ?? 0, c.basis, c.decidedOn, c.decidedBy ?? null, c.reason ?? null, c.causeCategory ?? null,
      c.systemicCause ?? null, c.simulated ? 1 : 0, c.batchId ?? null, c.demo ? 1 : 0, nowUtc()],
  );
}

/** Undoes a closure Jira refused (the move to Done failed): only a pack with no page yet. */
export async function deleteClosure(id) {
  await run("DELETE FROM audit_packs WHERE id = ? AND page_id IS NULL", [id]);
}

export { updateCapa } from './detectionQueries.js';

export async function closuresOf(capaKey) {
  const r = await run(`SELECT ${COLUMNS} FROM audit_packs WHERE capa_key = ? ORDER BY created_at LIMIT 50`, [capaKey]);
  return r.rows.map(closureRow);
}

/** Every closure (for the daily check): small rows. */
export async function allClosures() {
  const r = await run('SELECT capa_key, basis, round FROM audit_packs LIMIT 5000');
  return r.rows.map((x) => ({ capaKey: x.capa_key, basis: x.basis, round: Number(x.round) }));
}

// A claim older than this is a resolver that timed out mid-write: the pack may be written again
// (the writer first looks for a page with the pack's title, so it is never written twice).
const STALE_CLAIM_MS = 5 * 60_000;
const staleBefore = () => new Date(Date.now() - STALE_CLAIM_MS).toISOString().slice(0, 19).replace('T', ' ');

/** Closures whose page is not written yet, newest first (the close a person just watched comes first). */
export async function pendingAuditPacks(limit = 3) {
  const r = await run(
    `SELECT ${COLUMNS} FROM audit_packs WHERE status IN ('PENDING', 'FAILED') OR (status = 'WRITING' AND claimed_at < ?)
     ORDER BY created_at DESC LIMIT ${Number(limit)}`,
    [staleBefore()],
  );
  return r.rows.map(closureRow);
}

/** Claims a pack for writing (true if this call did), so two users never write it at once. */
export async function claimAuditPack(id) {
  const r = await run(
    `UPDATE audit_packs SET status = 'WRITING', claimed_at = ?
     WHERE id = ? AND (status IN ('PENDING', 'FAILED') OR (status = 'WRITING' AND claimed_at < ?))`,
    [nowUtc(), id, staleBefore()],
  );
  return Number(r?.rows?.affectedRows ?? 0) === 1;
}

export async function setAuditPage(id, { status, pageId = null, pageTitle = null, error = null }) {
  await run('UPDATE audit_packs SET status = ?, page_id = ?, page_title = ?, error = ? WHERE id = ?', [status, pageId, pageTitle, error, id]);
}

/** Training records on one SOP version (operator ids and dates only). */
export async function trainingOnVersion(sopCode, version) {
  const r = await run(
    'SELECT operator_id, completed_on FROM sop_training WHERE sop_code = ? AND sop_version = ? ORDER BY completed_on, operator_id LIMIT 2000',
    [sopCode, version],
  );
  return r.rows.map((x) => ({ operatorId: x.operator_id, completedOn: date(x.completed_on) }));
}

/** The daily check flags a CAPA once per round. */
export async function markUnprovenFlagged(capaKey, round) {
  await run('UPDATE capas SET unproven_flagged_round = ? WHERE issue_key = ?', [round, capaKey]);
}

export async function unprovenFlags() {
  const r = await run('SELECT issue_key, unproven_flagged_round FROM capas WHERE unproven_flagged_round IS NOT NULL LIMIT 5000');
  return new Map(r.rows.map((x) => [x.issue_key, Number(x.unproven_flagged_round)]));
}

/** All verdicts with their dates and actions (scorecard and daily check). */
export async function allVerdicts() {
  const r = await run('SELECT capa_key, checkpoint_day, as_of, verdict, details_json FROM verdicts ORDER BY as_of, checkpoint_day LIMIT 5000');
  return r.rows.map((x) => {
    let details = {};
    try { details = x.details_json ? JSON.parse(x.details_json) : {}; } catch (e) { details = {}; }
    return { capaKey: x.capa_key, checkpoint: Number(x.checkpoint_day), asOf: date(x.as_of), verdict: x.verdict, action: details.action ?? null };
  });
}

/** All root-cause proposals, small rows (scorecard). */
export async function allProposals() {
  const r = await run('SELECT capa_key, round, category, created_at FROM root_cause_proposals ORDER BY created_at LIMIT 5000');
  return r.rows.map((x) => ({ capaKey: x.capa_key, round: Number(x.round), category: x.category }));
}
