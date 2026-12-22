// Forge SQL access for verification (M7). Every read of weekly data stops at the working date
// (asOf), so future-dated rows stay hidden until the time slider reaches them. The verification
// job takes this module as its `db`; tests pass an in-memory stand-in.

import { sql } from '@forge/sql';
import { createHash } from 'node:crypto';
import { isoDate, nowUtc } from './importQueries.js';

export {
  loadStations, loadProduction, loadDefects, loadCapas, getCapa, updateCapa, plantWeekly,
} from './detectionQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const date = (v) => (v === null || v === undefined ? null : isoDate(v));

/** Approved SOP changes with a publish date: [{ capaKey, sopCode, newVersion, publishedOn, pageId }]. */
export async function approvedSopChanges() {
  const r = await run(
    "SELECT capa_key, sop_code, new_version, published_on, page_id FROM sop_changes WHERE status = 'APPROVED' AND published_on IS NOT NULL",
  );
  return r.rows.map((x) => ({
    capaKey: x.capa_key, sopCode: x.sop_code, newVersion: Number(x.new_version), publishedOn: date(x.published_on), pageId: x.page_id,
  }));
}

export async function activeOperators(stationId, shift) {
  const r = await run('SELECT operator_id FROM roster WHERE station_id = ? AND shift = ? AND active = TRUE', [stationId, shift]);
  return r.rows.map((x) => x.operator_id);
}

/** Training on an SOP at any version, completed on or before asOf. */
export async function trainingFor(sopCode, asOf) {
  const r = await run(
    'SELECT operator_id, sop_code, sop_version, completed_on FROM sop_training WHERE sop_code = ? AND completed_on <= ?',
    [sopCode, asOf],
  );
  return r.rows.map((x) => ({ operatorId: x.operator_id, sopCode: x.sop_code, version: Number(x.sop_version), completedOn: date(x.completed_on) }));
}

export const verdictId = (capaKey, effective, checkpoint) => createHash('sha1').update(`${capaKey}|${effective}|${checkpoint}`).digest('hex').slice(0, 40);

/** Checkpoint days already evaluated for this clock (CAPA and effective date). */
export async function doneCheckpoints(capaKey, effective) {
  const r = await run('SELECT checkpoint_day FROM verdicts WHERE capa_key = ? AND effective_date = ?', [capaKey, effective]);
  return r.rows.map((x) => Number(x.checkpoint_day));
}

export async function insertVerdict(v) {
  await run(
    `INSERT INTO verdicts (id, capa_key, checkpoint_day, as_of, effective_date, n1, x1, p1, upper95, p_value, verdict, note,
                           details_json, simulated, demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
    [verdictId(v.capaKey, v.effectiveDate, v.checkpoint), v.capaKey, v.checkpoint, v.asOf, v.effectiveDate, v.n1, v.x1, v.p1,
      v.upper95, v.pValue, v.verdict, v.note, JSON.stringify(v.details ?? {}), v.simulated ? 1 : 0, v.demo ? 1 : 0, nowUtc()],
  );
}

/** Latest verdicts, newest first (the Demo tab). */
export async function recentVerdicts(limit = 30) {
  const n = Math.max(1, Math.min(200, Math.trunc(Number(limit)) || 30));
  const r = await run(
    `SELECT capa_key, checkpoint_day, as_of, effective_date, n1, x1, p1, upper95, p_value, verdict, note, simulated, created_at
     FROM verdicts ORDER BY created_at DESC, checkpoint_day DESC LIMIT ${n}`,
  );
  return r.rows.map((x) => ({
    capaKey: x.capa_key, checkpoint: Number(x.checkpoint_day), asOf: date(x.as_of), effectiveDate: date(x.effective_date),
    n1: Number(x.n1), x1: Number(x.x1), p1: x.p1 === null ? null : Number(x.p1), upper95: x.upper95 === null ? null : Number(x.upper95),
    pValue: x.p_value === null ? null : Number(x.p_value), verdict: x.verdict, note: x.note,
    simulated: x.simulated === true || Number(x.simulated) === 1, createdAt: String(x.created_at),
  }));
}

// ---------- pages (UI redesign) ----------

/** Every SOP change, any status: [{ capaKey, status, stepNo, sopCode, newVersion, publishedOn, ... }]. */
export async function allSopChanges() {
  const r = await run(
    `SELECT id, capa_key, status, step_no, sop_code, new_version, published_on, page_id, before_text, after_text, reason,
            base_version, decided_by, decided_at, reject_reason, published_version, brief_page_id, follow_up_json, drafted_at
     FROM sop_changes ORDER BY COALESCE(published_on, DATE(drafted_at)), drafted_at`,
  );
  return r.rows.map(sopChangeRow);
}

const num = (v) => (v === null || v === undefined ? null : Number(v));
const json = (v) => {
  try { return v ? JSON.parse(v) : null; } catch (e) { return null; }
};

/** One sop_changes row as the app uses it. */
export function sopChangeRow(x) {
  return {
    id: x.id ?? null, capaKey: x.capa_key, status: x.status, stepNo: num(x.step_no), sopCode: x.sop_code,
    newVersion: num(x.new_version), publishedOn: date(x.published_on), pageId: x.page_id,
    beforeText: x.before_text, afterText: x.after_text, reason: x.reason, reasonHi: x.reason_hi ?? null,
    baseVersion: num(x.base_version), decidedBy: x.decided_by ?? null, decidedAt: x.decided_at ? String(x.decided_at) : null,
    rejectReason: x.reject_reason ?? null, publishedVersion: num(x.published_version), briefPageId: x.brief_page_id ?? null,
    followUp: json(x.follow_up_json), draftedAt: x.drafted_at ? String(x.drafted_at) : null,
  };
}

/** Active operators per shift at a station: Map(shift -> [operatorId]). */
export async function activeRosterByShift(stationId) {
  const r = await run('SELECT operator_id, shift FROM roster WHERE station_id = ? AND active = TRUE', [stationId]);
  const out = new Map();
  for (const x of r.rows) {
    if (!out.has(x.shift)) out.set(x.shift, []);
    out.get(x.shift).push(x.operator_id);
  }
  return out;
}

/** The detection rules that opened a CAPA (from its opening signal). */
export async function openingRules(capaKey) {
  const r = await run("SELECT details_json FROM signals WHERE capa_key = ? AND status = 'CAPA'", [capaKey]);
  const rules = new Set();
  for (const x of r.rows) {
    try { for (const rule of JSON.parse(x.details_json ?? '{}').rules ?? []) rules.add(rule); } catch (e) { /* ignore a bad row */ }
  }
  return [...rules];
}

/** True once "Load demo factory" (M8) has written demo rows. */
export async function demoLoaded() {
  const r = await run('SELECT COUNT(*) AS n FROM production_weekly WHERE demo = TRUE');
  return Number(r.rows[0]?.n ?? 0) > 0;
}
