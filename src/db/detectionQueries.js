// Forge SQL access for detection (M4). The detection job (src/jobs/detect.js) takes this module as
// its `db`, so tests pass an in-memory stand-in with the same functions.
// Same rules as importQueries.js: every value bound; LIMIT only as an integer literal; reads split
// by station so each SELECT stays small and fast.

import { sql } from '@forge/sql';
import { isoDate, nowUtc } from './importQueries.js';

const STATION_BATCH = 50;
const ID_BATCH = 200;

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();

function chunked(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
const num = (v) => (v === null || v === undefined ? null : Number(v));
const date = (v) => (v === null || v === undefined ? null : isoDate(v));

// ---------- weekly data ----------

/** Stations with the last week detection evaluated: [{ id, code, lineId, scannedThrough, demo, batchId }]. */
export async function loadStations() {
  const r = await run('SELECT id, code, line_id, scanned_through, demo, batch_id FROM stations');
  return r.rows.map((x) => ({
    id: x.id, code: x.code, lineId: x.line_id, scannedThrough: date(x.scanned_through),
    demo: x.demo === true || Number(x.demo) === 1, batchId: x.batch_id ?? null,
  }));
}

export async function setScannedThrough(stationId, week) {
  await run('UPDATE stations SET scanned_through = ? WHERE id = ?', [week, stationId]);
}

/** Moves scanned_through back to `week` if it is later (or unset), so later weeks are evaluated again. */
export async function rewindScannedThrough(stationId, week) {
  await run('UPDATE stations SET scanned_through = ? WHERE id = ? AND (scanned_through IS NULL OR scanned_through > ?)', [week, stationId, week]);
}

/** Latest week with line data on or before asOf, or null. */
export async function latestWeek(asOf) {
  const r = await run('SELECT MAX(week_start) AS w FROM production_weekly WHERE week_start <= ?', [asOf]);
  return date(r.rows[0]?.w);
}

/** Parts and defects per station, week and shift in [from, to], all sources added up. */
export async function loadProduction(stationIds, from, to) {
  const out = [];
  for (const ids of chunked(stationIds, STATION_BATCH)) {
    const r = await run(
      `SELECT station_id, week_start, shift, SUM(parts) AS parts, SUM(defects) AS defects FROM production_weekly
       WHERE station_id IN (${marks(ids.length)}) AND week_start >= ? AND week_start <= ?
       GROUP BY station_id, week_start, shift`,
      [...ids, from, to],
    );
    out.push(...r.rows.map((x) => ({
      stationId: x.station_id, week: date(x.week_start), shift: x.shift, parts: Number(x.parts), defects: Number(x.defects),
    })));
  }
  return out;
}

/**
 * Parts and defects per production line and week up to asOf, all stations, shifts and sources added
 * up, in one grouped read (the Overview's plant-wide trend): [{ week, line, parts, defects }]. The
 * line is its code (L2); a line with no code yet goes by its id.
 */
export async function plantWeekly(asOf) {
  const r = await run(
    `SELECT COALESCE(l.code, s.line_id) AS line, p.week_start, SUM(p.parts) AS parts, SUM(p.defects) AS defects
     FROM production_weekly p
     JOIN stations s ON s.id = p.station_id
     LEFT JOIN \`lines\` l ON l.id = s.line_id
     WHERE p.week_start <= ?
     GROUP BY s.line_id, l.code, p.week_start`,
    [asOf],
  );
  return r.rows.map((x) => ({ week: date(x.week_start), line: x.line, parts: Number(x.parts), defects: Number(x.defects) }));
}

/** Defects per station, week, shift and code in [from, to], all sources added up. */
export async function loadDefects(stationIds, from, to) {
  const out = [];
  for (const ids of chunked(stationIds, STATION_BATCH)) {
    const r = await run(
      `SELECT station_id, week_start, shift, defect_code, SUM(defects) AS defects FROM defects_weekly
       WHERE station_id IN (${marks(ids.length)}) AND week_start >= ? AND week_start <= ?
       GROUP BY station_id, week_start, shift, defect_code`,
      [...ids, from, to],
    );
    out.push(...r.rows.map((x) => ({
      stationId: x.station_id, week: date(x.week_start), shift: x.shift, defectCode: x.defect_code, defects: Number(x.defects),
    })));
  }
  return out;
}

// ---------- CAPAs ----------

const capaRow = (x) => ({
  issueKey: x.issue_key,
  stationId: x.station_id,
  defectCode: x.defect_code,
  shift: x.shift,
  stage: x.stage,
  baselineStart: date(x.baseline_start),
  baselineEnd: date(x.baseline_end),
  n0: num(x.n0),
  x0: num(x.x0),
  spikeStart: date(x.spike_start),
  spikeEnd: date(x.spike_end),
  spikeN: num(x.spike_n),
  spikeX: num(x.spike_x),
  ps: num(x.ps),
  effectiveDate: date(x.effective_date),
  stationCode: x.station_code ?? null,
  reopenCount: num(x.reopen_count) ?? 0,
  lastReopenOn: date(x.last_reopen_on),
  eReason: x.e_reason ?? null,
  outcome: x.outcome ?? null,
  closedOn: date(x.closed_on),
  batchId: x.batch_id ?? null,
  demo: x.demo === true || Number(x.demo) === 1,
  sopVersionAtE: num(x.sop_version_at_e),
  rootCauseCategory: x.root_cause_category ?? null,
  escalated: x.escalated === true || Number(x.escalated) === 1,
  systemicCause: x.systemic_cause ?? null,
});

const CAPA_COLUMNS = `issue_key, station_id, station_code, defect_code, shift, stage, baseline_start, baseline_end, n0, x0,
  spike_start, spike_end, spike_n, spike_x, ps, effective_date, reopen_count, last_reopen_on, e_reason, outcome,
  closed_on, batch_id, demo, sop_version_at_e, root_cause_category, escalated, systemic_cause`;

/** Every CAPA (open and closed: closed ones still keep their windows out of baselines). */
export async function loadCapas() {
  const r = await run(`SELECT ${CAPA_COLUMNS} FROM capas`);
  return r.rows.map(capaRow);
}

export async function getCapa(issueKey) {
  const r = await run(`SELECT ${CAPA_COLUMNS} FROM capas WHERE issue_key = ?`, [issueKey]);
  return r.rows.length ? capaRow(r.rows[0]) : null;
}

const CAPA_UPDATABLE = {
  stage: 'stage', effectiveDate: 'effective_date', eReason: 'e_reason', sopPageId: 'sop_page_id',
  sopVersionAtE: 'sop_version_at_e', reopenCount: 'reopen_count', lastReopenOn: 'last_reopen_on',
  escalated: 'escalated', outcome: 'outcome', closedOn: 'closed_on',
  rootCauseCategory: 'root_cause_category', systemicCause: 'systemic_cause',
};

/** Updates the named CAPA fields (whitelisted). */
export async function updateCapa(issueKey, fields) {
  const keys = Object.keys(fields).filter((k) => CAPA_UPDATABLE[k]);
  if (!keys.length) return;
  const values = keys.map((k) => (typeof fields[k] === 'boolean' ? (fields[k] ? 1 : 0) : fields[k] ?? null));
  await run(`UPDATE capas SET ${keys.map((k) => `${CAPA_UPDATABLE[k]} = ?`).join(', ')} WHERE issue_key = ?`, [...values, issueKey]);
}

export async function insertCapa(c) {
  await run(
    `INSERT INTO capas (issue_key, station_id, station_code, defect_code, shift, stage, baseline_start, baseline_end, n0, x0,
                        spike_start, spike_end, spike_n, spike_x, ps, reopen_count, escalated, root_cause_category,
                        batch_id, demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
    [c.issueKey, c.stationId, c.stationCode ?? null, c.defectCode, c.shift, c.stage, c.baselineStart, c.baselineEnd, c.n0, c.x0,
      c.spikeStart, c.spikeEnd, c.spikeN, c.spikeX, c.ps, c.rootCauseCategory ?? null, c.batchId ?? null, c.demo ? 1 : 0, nowUtc()],
  );
}

export async function updateCapaSpike(issueKey, { spikeEnd, spikeN, spikeX, ps }) {
  await run('UPDATE capas SET spike_end = ?, spike_n = ?, spike_x = ?, ps = ? WHERE issue_key = ?',
    [spikeEnd, spikeN, spikeX, ps, issueKey]);
}

export async function setCapaStage(issueKey, stage) {
  await run('UPDATE capas SET stage = ? WHERE issue_key = ?', [stage, issueKey]);
}

// ---------- signals ----------

/** Which of these signal ids are already recorded. */
/**
 * Signals already recorded. A signal dismissed by "Undo import" is dropped here instead, so the
 * same week found again (the data was imported again) is handled as new.
 */
export async function existingSignalIds(ids) {
  const found = new Set();
  for (const batch of chunked(ids, ID_BATCH)) {
    const r = await run(`SELECT id, status FROM signals WHERE id IN (${marks(batch.length)})`, batch);
    const dismissed = r.rows.filter((x) => x.status === 'DISMISSED').map((x) => x.id);
    if (dismissed.length) await run(`DELETE FROM signals WHERE status = 'DISMISSED' AND id IN (${marks(dismissed.length)})`, dismissed);
    for (const x of r.rows) if (x.status !== 'DISMISSED') found.add(x.id);
  }
  return found;
}

export async function insertSignal(s) {
  await run(
    `INSERT INTO signals (id, station_id, defect_code, week_start, rule, rate, baseline_rate, status, capa_key,
                          shift, series_code, parts, defects, details_json, demo, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [s.id, s.stationId, s.defectCode, s.weekStart, s.rule, s.rate, s.baselineRate, s.status, s.capaKey ?? null,
      s.shift, s.seriesCode, s.parts, s.defects, JSON.stringify(s.details ?? {}), s.demo ? 1 : 0, nowUtc()],
  );
}

export async function deleteSignal(id) {
  await run('DELETE FROM signals WHERE id = ?', [id]);
}

export async function updateSignal(id, { status, capaKey }) {
  await run('UPDATE signals SET status = ?, capa_key = ? WHERE id = ?', [status, capaKey ?? null, id]);
}

const signalRow = (x) => ({
  id: x.id,
  stationId: x.station_id,
  stationCode: x.station_code ?? null,
  defectCode: x.defect_code,
  weekStart: date(x.week_start),
  rule: x.rule,
  rate: Number(x.rate),
  baselineRate: Number(x.baseline_rate),
  status: x.status,
  capaKey: x.capa_key,
  shift: x.shift,
  seriesCode: x.series_code,
  parts: num(x.parts),
  defects: num(x.defects),
  details: x.details_json ? JSON.parse(x.details_json) : {},
});

/** Openers whose Jira issue may or may not exist (a run stopped between the claim and the issue). */
export async function loadOpeningSignals() {
  const r = await run("SELECT * FROM signals WHERE status = 'OPENING'");
  return r.rows.map(signalRow);
}

/** Recorded signals of these stations (any status). */
export async function loadSignalsForStations(stationIds) {
  const out = [];
  for (const ids of chunked(stationIds, STATION_BATCH)) {
    const r = await run(`SELECT * FROM signals WHERE station_id IN (${marks(ids.length)})`, ids);
    out.push(...r.rows.map(signalRow));
  }
  return out;
}

/** The latest signals with their station code, for the Data tab. */
export async function recentSignals(limit = 30) {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit) || 30)));
  const r = await run(
    `SELECT s.*, st.code AS station_code FROM signals s LEFT JOIN stations st ON st.id = s.station_id
     ORDER BY s.week_start DESC, s.created_at DESC LIMIT ${n}`,
  );
  return r.rows.map(signalRow).map((x) => ({ ...x, stationCode: x.stationCode ?? x.details?.stationCode ?? null }));
}

/**
 * Imports that finished before this detection run started and still show no result: this run read
 * their weeks, so they are checked. An import's own detection run overwrites this with its result.
 */
export async function markPendingImportsChecked(before, text = 'Checked') {
  const stamp = String(before).replace('T', ' ').replace(/\.\d+Z?$|Z$/, '').slice(0, 19);
  const r = await run(
    `UPDATE imports SET found = ? WHERE found IS NULL AND status = 'DONE' AND kind IN ('line', 'defects')
       AND run_detection = 1 AND updated_at < ?`,
    [text, stamp],
  );
  return Number(r?.rows?.affectedRows ?? 0);
}

/** The demo factory runs detection itself: its result goes on its own imports that wait for one. */
export async function setBatchFound(batchId, found) {
  await run(
    `UPDATE imports SET found = ? WHERE batch_id = ? AND found IS NULL AND status = 'DONE' AND kind = 'defects'`,
    [String(found).slice(0, 255), batchId],
  );
}

/** What detection found after an import, shown in Past imports ("1 new problem"). */
/**
 * The stored weeks the imports of this import's batch changed (line data and its defects file):
 * [{ station, week, codes, fileName }].
 */
export async function correctionsOfBatch(importId) {
  const r = await run(
    `SELECT file_name, corrected_json FROM imports
     WHERE batch_id = (SELECT batch_id FROM imports WHERE id = ?) AND status = 'DONE' AND corrected_json IS NOT NULL`,
    [importId],
  );
  const out = [];
  for (const x of r.rows) {
    let list = [];
    try { list = JSON.parse(x.corrected_json); } catch (e) { list = []; }
    for (const c of Array.isArray(list) ? list : []) out.push({ ...c, fileName: x.file_name });
  }
  return out;
}

export async function setImportFound(importId, found) {
  await run('UPDATE imports SET found = ? WHERE id = ?', [String(found).slice(0, 255), importId]);
}
