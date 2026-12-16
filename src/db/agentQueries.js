// Forge SQL access for the Rovo agent's actions (M5). Reads stored, precomputed data only: weekly
// totals, signals, verdicts, roster, training, CAPAs. Every query is parameterised, bounded by a
// station list, a date window or a LIMIT, and uses an index, so each stays well under 5 s.

import { sql } from '@forge/sql';
import { isoDate, nowUtc } from './importQueries.js';
import { activeVersionWithRows } from './mlScoreQueries.js';
import { rowsForStations } from '../engine/mlScores.js';

export { getCapa, loadCapas } from './detectionQueries.js';
export { activeRosterByShift, allSopChanges } from './verificationQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
const date = (v) => (v === null || v === undefined ? null : isoDate(v));
const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Stations of a line by line code (L2): [{ id, code, lineCode }]. Codes follow L<line>_S<station>. */
export async function stationsOfLine(lineCode) {
  const r = await run(
    'SELECT s.id, s.code, l.code AS line_code FROM stations s LEFT JOIN `lines` l ON l.id = s.line_id WHERE l.code = ? OR s.code LIKE ? ORDER BY s.code LIMIT 500',
    [lineCode, `${lineCode}\\_%`],
  );
  return r.rows.map((x) => ({ id: x.id, code: x.code, lineCode: x.line_code ?? lineCode }));
}

export async function allStations() {
  const r = await run('SELECT s.id, s.code, l.code AS line_code FROM stations s LEFT JOIN `lines` l ON l.id = s.line_id ORDER BY s.code LIMIT 2000');
  return r.rows.map((x) => ({ id: x.id, code: x.code, lineCode: x.line_code ?? null }));
}

export async function stationByCode(code) {
  const r = await run('SELECT id, code FROM stations WHERE code = ?', [code]);
  return r.rows[0] ? { id: r.rows[0].id, code: r.rows[0].code } : null;
}

/** Parts and defects per station and shift in [from, to] (week_start), zero-output weeks counted out. */
export async function productionTotals(stationIds, from, to) {
  if (!stationIds.length) return [];
  const r = await run(
    `SELECT station_id, shift, SUM(parts) AS parts, SUM(defects) AS defects, COUNT(*) AS weeks
     FROM production_weekly WHERE station_id IN (${marks(stationIds.length)}) AND week_start >= ? AND week_start <= ? AND parts > 0
     GROUP BY station_id, shift`,
    [...stationIds, from, to],
  );
  return r.rows.map((x) => ({ stationId: x.station_id, shift: x.shift, parts: Number(x.parts), defects: Number(x.defects), weeks: Number(x.weeks) }));
}

/** Defects per station, shift and defect code in [from, to]. */
export async function defectTotals(stationIds, from, to) {
  if (!stationIds.length) return [];
  const r = await run(
    `SELECT station_id, shift, defect_code, SUM(defects) AS defects
     FROM defects_weekly WHERE station_id IN (${marks(stationIds.length)}) AND week_start >= ? AND week_start <= ?
     GROUP BY station_id, shift, defect_code`,
    [...stationIds, from, to],
  );
  return r.rows.map((x) => ({ stationId: x.station_id, shift: x.shift, code: x.defect_code, defects: Number(x.defects) }));
}

/** Latest week with line data on or before asOf, across these stations. */
export async function latestWeekOf(stationIds, asOf) {
  if (!stationIds.length) return null;
  const r = await run(
    `SELECT MAX(week_start) AS w FROM production_weekly WHERE station_id IN (${marks(stationIds.length)}) AND week_start <= ?`,
    [...stationIds, asOf],
  );
  return date(r.rows[0]?.w ?? null);
}

/** Signals still open in [from, to]: WATCH, or CAPA/ATTACHED. With the station code. */
export async function openSignals(from, to, limit = 200) {
  const r = await run(
    `SELECT s.id, s.station_id, st.code AS station_code, s.shift, s.defect_code, s.series_code, s.week_start, s.rule, s.rate,
            s.baseline_rate, s.status, s.capa_key, s.parts, s.defects, s.details_json
     FROM signals s LEFT JOIN stations st ON st.id = s.station_id
     WHERE s.status IN ('WATCH', 'REVIEW', 'CAPA', 'ATTACHED') AND s.week_start >= ? AND s.week_start <= ?
     ORDER BY s.week_start DESC LIMIT ${Math.max(1, Math.min(500, Number(limit) || 200))}`,
    [from, to],
  );
  return r.rows.map((x) => {
    let details = {};
    try { details = x.details_json ? JSON.parse(x.details_json) : {}; } catch (e) { details = {}; }
    return {
      id: x.id, stationId: x.station_id, stationCode: x.station_code ?? details.stationCode ?? null, shift: x.shift,
      defectCode: x.defect_code, seriesCode: x.series_code, weekStart: date(x.week_start), rule: x.rule,
      rules: details.rules ?? (x.rule ? [x.rule] : []), rate: Number(x.rate), baselineRate: Number(x.baseline_rate),
      status: x.status, capaKey: x.capa_key, parts: num(x.parts), defects: num(x.defects), expected: details.expected ?? null,
    };
  });
}

/** This CAPA's verdicts, oldest first, with their details. */
export async function verdictsOf(capaKey) {
  const r = await run(
    `SELECT id, checkpoint_day, as_of, effective_date, n1, x1, p1, upper95, p_value, verdict, note, simulated, details_json
     FROM verdicts WHERE capa_key = ? ORDER BY as_of, checkpoint_day LIMIT 50`,
    [capaKey],
  );
  return r.rows.map((x) => {
    let details = {};
    try { details = x.details_json ? JSON.parse(x.details_json) : {}; } catch (e) { details = {}; }
    return {
      id: x.id, checkpoint: Number(x.checkpoint_day), asOf: date(x.as_of), effectiveDate: date(x.effective_date),
      n1: Number(x.n1), x1: Number(x.x1), p1: num(x.p1), upper95: num(x.upper95), pValue: num(x.p_value),
      verdict: x.verdict, note: x.note, simulated: x.simulated === true || Number(x.simulated) === 1, details,
    };
  });
}

/** All verdicts (for the scorecard): [{ capaKey, verdict }]. */
export async function verdictOutcomes() {
  const r = await run('SELECT capa_key, verdict, checkpoint_day FROM verdicts LIMIT 5000');
  return r.rows.map((x) => ({ capaKey: x.capa_key, verdict: x.verdict, checkpoint: Number(x.checkpoint_day) }));
}

/** Training records of one SOP (any version) completed on or before asOf. */
export async function trainingOf(sopCode, asOf) {
  const r = await run(
    'SELECT operator_id, sop_version, completed_on FROM sop_training WHERE sop_code = ? AND completed_on <= ? LIMIT 20000',
    [sopCode, asOf],
  );
  return r.rows.map((x) => ({ operatorId: x.operator_id, version: Number(x.sop_version), completedOn: date(x.completed_on) }));
}

/**
 * The scores in use for these stations ({ id, code }): the active uploaded version if there is one,
 * otherwise the demo factory's bundled scores. source: UPLOADED (with its version) or DEMO.
 */
export async function activeMlScores(stations) {
  const v = await activeVersionWithRows();
  if (v) return { source: 'UPLOADED', version: v.version, uploadedAt: v.uploadedAt, rows: rowsForStations(v, stations) };
  return { source: 'DEMO', version: null, rows: await mlScores(stations.map((s) => s.id)) };
}

/** The demo factory's bundled ML station scores for these stations (empty if not loaded). */
export async function mlScores(stationIds) {
  if (!stationIds.length) return [];
  const r = await run(
    `SELECT station_id, shap_share, model_mcc, rows_scored, trained_from, trained_to FROM ml_station_scores WHERE station_id IN (${marks(stationIds.length)})`,
    stationIds,
  );
  return r.rows.map((x) => ({
    stationId: x.station_id, shapShare: Number(x.shap_share), modelMcc: num(x.model_mcc), rowsScored: num(x.rows_scored),
    trainedFrom: date(x.trained_from), trainedTo: date(x.trained_to),
  }));
}

// ---------- evidence checks ----------

const exists = async (query, params) => (await run(query, params)).rows.length > 0;
export const signalExists = (id) => exists('SELECT 1 FROM signals WHERE id = ?', [id]);
export const verdictExists = (id) => exists('SELECT 1 FROM verdicts WHERE id = ?', [id]);
export const proposalExists = (id) => exists('SELECT 1 FROM root_cause_proposals WHERE id = ?', [id]);
/** Does the station have a score in the scores in use (the active upload, else the demo's bundled ones)? */
export async function mlScoreExists(stationId, stationCode) {
  const v = await activeVersionWithRows();
  if (v) return v.rows.some((r) => r.stationCode === stationCode);
  return exists('SELECT 1 FROM ml_station_scores WHERE station_id = ?', [stationId]);
}

// ---------- root-cause proposals ----------

export async function proposalsOf(capaKey) {
  const r = await run(
    'SELECT id, round, category, systemic_cause, reasoning, proposed_by, created_at FROM root_cause_proposals WHERE capa_key = ? ORDER BY created_at LIMIT 100',
    [capaKey],
  );
  return r.rows.map((x) => ({
    id: x.id, round: Number(x.round), category: x.category, systemicCause: x.systemic_cause, reasoning: x.reasoning,
    proposedBy: x.proposed_by, createdAt: String(x.created_at), source: 'proposal',
  }));
}

/** Latest proposal of every CAPA (for the scorecard): Map(key -> category). */
export async function latestProposalCategories() {
  const r = await run('SELECT capa_key, category, created_at FROM root_cause_proposals ORDER BY created_at LIMIT 5000');
  const out = new Map();
  for (const x of r.rows) out.set(x.capa_key, x.category);
  return out;
}

export async function insertProposal(p) {
  await run(
    `INSERT INTO root_cause_proposals (id, capa_key, round, category, systemic_cause, reasoning, evidence_json, proposed_by, batch_id, demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, p.capaKey, p.round, p.category, p.systemicCause, p.reasoning ?? null, JSON.stringify(p.evidence ?? []), p.proposedBy ?? null,
      p.batchId ?? null, p.demo ? 1 : 0, nowUtc()],
  );
}

// ---------- SOP changes ----------

/** Marks this CAPA's open drafts superseded by a newer draft. */
export async function supersedeDrafts(capaKey) {
  await run("UPDATE sop_changes SET status = 'SUPERSEDED' WHERE capa_key = ? AND status = 'DRAFT'", [capaKey]);
}

export async function insertDraftSopChange(c) {
  await run(
    `INSERT INTO sop_changes (id, capa_key, page_id, base_version, step_no, before_text, after_text, reason, reason_hi, evidence_json, status,
                              sop_code, drafted_by, drafted_at, batch_id, demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?)`,
    [c.id, c.capaKey, c.pageId, c.baseVersion, c.stepNo, c.beforeText, c.afterText, c.reason, c.reasonHi ?? null, JSON.stringify(c.evidence ?? []),
      c.sopCode, c.draftedBy ?? null, nowUtc(), c.batchId ?? null, c.demo ? 1 : 0],
  );
}

// ---------- training tasks (per CAPA) ----------

export async function trainingTasksOf(capaKey) {
  const r = await run('SELECT operator_id, shift, task_key, status FROM training WHERE capa_key = ? LIMIT 5000', [capaKey]);
  return r.rows.map((x) => ({ operatorId: x.operator_id, shift: x.shift, taskKey: x.task_key, status: x.status }));
}

export async function insertTrainingRows(capaKey, shift, taskKey, operatorIds, { batchId = null, demo = false } = {}) {
  for (const op of operatorIds) {
    await run(
      `INSERT INTO training (capa_key, operator_id, shift, task_key, status, batch_id, demo) VALUES (?, ?, ?, ?, 'OPEN', ?, ?)
       ON DUPLICATE KEY UPDATE task_key = VALUES(task_key), shift = VALUES(shift), status = 'OPEN', completed_at = NULL`,
      [capaKey, op, shift, taskKey, batchId, demo ? 1 : 0],
    );
  }
}
