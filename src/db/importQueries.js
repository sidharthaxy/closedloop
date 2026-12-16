// Forge SQL access for CSV imports. Every value is bound with sql.prepare + bindParams.
// The import job (src/jobs/importCsv.js) takes this module as its `db`, so tests can pass an
// in-memory stand-in with the same functions (tests/importJob.test.js).
//
// Limits respected here (Forge SQL docs): one statement per call; request 1 MiB; response 4 MiB;
// SELECT 5 s; INSERT/UPDATE/DELETE 10 s. Writes go in batches of BATCH rows; reads that could grow
// are split by station and paged.
// LIMIT and OFFSET never take a bound parameter: Forge SQL rejects that ("ERROR 1210: Incorrect
// arguments to LIMIT", seen live on 12 Dec 2026). Limits are integer literals written into the query.
// tests/sqlQueries.test.js guards this.

import { sql } from '@forge/sql';

export const BATCH = 500;
const STATION_BATCH = 50;
const CHUNK_PAGE = 12; // 12 chunks of at most ~64 KB per read, well under the 4 MiB response limit

/** Forge SQL returns DATE as a string (sometimes with a time part); keep YYYY-MM-DD. */
export function isoDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** MySQL DATETIME text for now, in UTC. */
export function nowUtc() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

const asBool = (v) => v === true || Number(v) === 1;

function chunked(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function run(query, params = []) {
  return sql.prepare(query).bindParams(...params).execute();
}

/** INSERT … VALUES (…),(…) ON DUPLICATE KEY UPDATE …, in batches. */
async function bulkUpsert(table, columns, rows, updateColumns) {
  const tuple = `(${columns.map(() => '?').join(', ')})`;
  // No update columns: keep the stored row as it is (never rewrite an id on a duplicate code).
  const update = updateColumns.length
    ? updateColumns.map((c) => `${c} = VALUES(${c})`).join(', ')
    : `${columns[0]} = ${columns[0]}`;
  for (const batch of chunked(rows, BATCH)) {
    const query = `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${batch.map(() => tuple).join(', ')}`
      + ` ON DUPLICATE KEY UPDATE ${update}`;
    await run(query, batch.flat());
  }
}

// ---------- imports (status row) ----------

const IMPORT_COLUMNS = new Set([
  'status', 'chunks_received', 'rows_total', 'rows_to_write', 'rows_written', 'rows_new', 'rows_changed',
  'rows_unchanged', 'rows_removed', 'stations_created', 'error_count', 'errors_json', 'message', 'check_only', 'found', 'mode', 'corrected_json',
]);

export async function createImport({ id, kind, fileName, header, totalChunks, createdBy, runDetection = true, batchId = null, status = 'RECEIVING', checkOnly = false, demo = false, mode = null }) {
  const now = nowUtc();
  await run(
    `INSERT INTO imports (id, kind, file_name, header, status, total_chunks, created_by, run_detection, batch_id, check_only, demo, mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, kind, fileName, header, status, totalChunks, createdBy, runDetection ? 1 : 0, batchId ?? id, checkOnly ? 1 : 0, demo ? 1 : 0, mode, now, now],
  );
}

export async function updateImport(id, fields) {
  const cols = Object.keys(fields).filter((c) => IMPORT_COLUMNS.has(c));
  if (!cols.length) return;
  await run(
    `UPDATE imports SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    [...cols.map((c) => fields[c]), nowUtc(), id],
  );
}

export async function getImport(id) {
  const r = await run('SELECT * FROM imports WHERE id = ?', [id]);
  return r.rows[0] ?? null;
}

export async function listImports(limit = 10) {
  const n = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 10));
  const r = await run(
    `SELECT id, kind, file_name, status, total_chunks, chunks_received, rows_total, rows_written, rows_new,
            rows_changed, rows_unchanged, rows_removed, stations_created, error_count, message, batch_id, found, run_detection, mode,
            check_only, demo, created_at, updated_at
     FROM imports WHERE check_only = FALSE AND status <> 'CANCELLED' ORDER BY created_at DESC LIMIT ${n}`,
  );
  return r.rows;
}

// ---------- staged chunks ----------

export async function putChunk(importId, seq, firstLine, body) {
  await run(
    `INSERT INTO import_chunks (import_id, seq, first_line, body) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE first_line = VALUES(first_line), body = VALUES(body)`,
    [importId, seq, firstLine, body],
  );
}

export async function countChunks(importId) {
  const r = await run('SELECT COUNT(*) AS n FROM import_chunks WHERE import_id = ?', [importId]);
  return Number(r.rows[0].n);
}

/** All chunks of an import in order: [{ seq, firstLine, body }]. Pages by seq (keyset). */
export async function loadChunks(importId) {
  const out = [];
  let after = -1;
  for (;;) {
    const r = await run(
      `SELECT seq, first_line, body FROM import_chunks WHERE import_id = ? AND seq > ? ORDER BY seq LIMIT ${CHUNK_PAGE}`,
      [importId, after],
    );
    out.push(...r.rows.map((x) => ({ seq: Number(x.seq), firstLine: Number(x.first_line), body: x.body })));
    if (r.rows.length < CHUNK_PAGE) return out;
    after = out[out.length - 1].seq;
  }
}

export async function deleteChunks(importId) {
  await run('DELETE FROM import_chunks WHERE import_id = ?', [importId]);
}

// ---------- lines and stations ----------

export async function loadLines() {
  const r = await run('SELECT id, code FROM `lines`');
  return r.rows.map((x) => ({ id: x.id, code: x.code }));
}

export async function loadStations() {
  const r = await run('SELECT id, code, line_id FROM stations');
  return r.rows.map((x) => ({ id: x.id, code: x.code, lineId: x.line_id }));
}

/** Lines and stations a demo-factory import creates carry demo = TRUE (stations also its batch). */
export async function insertLines(rows) {
  await bulkUpsert('`lines`', ['id', 'code', 'name', 'demo'], rows.map((l) => [l.id, l.code, l.name, l.demo ? 1 : 0]), []);
}

export async function insertStations(rows) {
  await bulkUpsert('stations', ['id', 'line_id', 'code', 'name', 'demo', 'batch_id'],
    rows.map((s) => [s.id, s.lineId, s.code, null, s.demo ? 1 : 0, s.demo ? s.batchId ?? null : null]), []);
}

// ---------- weekly data ----------

/** Line data from CSV for the given stations and week range: [{ stationId, week, shift, parts, defects }]. */
export async function loadProduction(stationIds, from, to) {
  const out = [];
  for (const ids of chunked(stationIds, STATION_BATCH)) {
    const r = await run(
      `SELECT station_id, week_start, shift, parts, defects, batch_id FROM production_weekly
       WHERE source = 'csv' AND station_id IN (${ids.map(() => '?').join(', ')}) AND week_start BETWEEN ? AND ?`,
      [...ids, from, to],
    );
    out.push(...r.rows.map((x) => ({
      stationId: x.station_id, week: isoDate(x.week_start), shift: x.shift, parts: Number(x.parts), defects: Number(x.defects), batchId: x.batch_id ?? null,
    })));
  }
  return out;
}

/** Defect codes from CSV for the given stations and week range. */
export async function loadDefects(stationIds, from, to) {
  const out = [];
  for (const ids of chunked(stationIds, STATION_BATCH)) {
    const r = await run(
      `SELECT station_id, week_start, shift, defect_code, defects, batch_id FROM defects_weekly
       WHERE source = 'csv' AND station_id IN (${ids.map(() => '?').join(', ')}) AND week_start BETWEEN ? AND ?`,
      [...ids, from, to],
    );
    out.push(...r.rows.map((x) => ({
      stationId: x.station_id, week: isoDate(x.week_start), shift: x.shift, defectCode: x.defect_code, defects: Number(x.defects), batchId: x.batch_id ?? null,
    })));
  }
  return out;
}

export async function upsertProduction(rows, batchId = null, demo = false) {
  await bulkUpsert('production_weekly', ['station_id', 'week_start', 'shift', 'parts', 'defects', 'source', 'demo', 'batch_id'],
    rows.map((r) => [r.stationId, r.week, r.shift, r.parts, r.defects, 'csv', demo ? 1 : 0, batchId]), ['parts', 'defects', 'batch_id']);
}

/** Deletes the CSV breakdown of each station-week-shift in keys, then inserts rows. */
export async function replaceDefects(keys, rows, batchId = null, demo = false) {
  for (const batch of chunked(keys, 200)) {
    const where = batch.map(() => '(station_id = ? AND week_start = ? AND shift = ?)').join(' OR ');
    await run(`DELETE FROM defects_weekly WHERE source = 'csv' AND (${where})`,
      batch.flatMap((k) => [k.stationId, k.week, k.shift]));
  }
  await bulkUpsert('defects_weekly', ['station_id', 'week_start', 'shift', 'defect_code', 'defects', 'source', 'demo', 'batch_id'],
    rows.map((r) => [r.stationId, r.week, r.shift, r.defectCode, r.defects, 'csv', demo ? 1 : 0, batchId]), ['defects', 'batch_id']);
}

// ---------- roster and training ----------

export async function loadRoster() {
  const r = await run('SELECT operator_id, station_id, shift, active, batch_id, demo FROM roster');
  return r.rows.map((x) => ({
    operator: x.operator_id, stationId: x.station_id, shift: x.shift, active: asBool(x.active), batchId: x.batch_id ?? null, demo: asBool(x.demo),
  }));
}

export async function upsertRoster(rows, batchId = null, demo = false) {
  // A row in the file is current again, whatever an earlier "Replace roster" did to it.
  await bulkUpsert('roster', ['operator_id', 'station_id', 'shift', 'active', 'demo', 'batch_id', 'deactivated_by'],
    rows.map((r) => [r.operator, r.stationId, r.shift, r.active ? 1 : 0, demo ? 1 : 0, batchId, null]), ['active', 'batch_id', 'deactivated_by']);
}

/** "Replace roster": operators missing from the file become inactive (kept for history, never deleted). */
export async function deactivateRoster(keys, batchId) {
  for (const batch of chunked(keys, 100)) {
    const where = batch.map(() => '(operator_id = ? AND station_id = ? AND shift = ?)').join(' OR ');
    await run(`UPDATE roster SET active = FALSE, deactivated_by = ? WHERE demo = FALSE AND active = TRUE AND (${where})`,
      [batchId, ...batch.flatMap((k) => [k.operator, k.stationId, k.shift])]);
  }
}

/** Undo of a "Replace roster" import: the operators it made inactive are active again. */
export async function reactivateRoster(batchId) {
  const r = await run('UPDATE roster SET active = TRUE, deactivated_by = NULL WHERE deactivated_by = ?', [batchId]);
  return Number(r?.rows?.affectedRows ?? 0);
}

export async function loadTraining() {
  const r = await run('SELECT operator_id, sop_code, sop_version, completed_on, batch_id FROM sop_training');
  return r.rows.map((x) => ({
    operator: x.operator_id, sop: x.sop_code, version: Number(x.sop_version), completedOn: isoDate(x.completed_on), batchId: x.batch_id ?? null,
  }));
}

export async function upsertTraining(rows, batchId = null, demo = false) {
  await bulkUpsert('sop_training', ['operator_id', 'sop_code', 'sop_version', 'completed_on', 'demo', 'batch_id'],
    rows.map((r) => [r.operator, r.sop, r.version, r.completedOn, demo ? 1 : 0, batchId]), ['completed_on', 'batch_id']);
}

// ---------- summary for the Data tab ----------

export async function dataSummary({ demoBatchId = null } = {}) {
  const one = async (query, params = []) => Number((await run(query, params)).rows[0].n);
  return {
    lines: await one('SELECT COUNT(*) AS n FROM `lines`'),
    stations: await one('SELECT COUNT(*) AS n FROM stations'),
    productionCsv: await one("SELECT COUNT(*) AS n FROM production_weekly WHERE source = 'csv'"),
    productionAll: await one('SELECT COUNT(*) AS n FROM production_weekly'),
    // The demo factory's rows go through the real import: they carry the demo batch id (and some demo = TRUE).
    productionDemo: await one('SELECT COUNT(*) AS n FROM production_weekly WHERE demo = TRUE OR batch_id = ?', [demoBatchId ?? '']),
    defectsCsv: await one("SELECT COUNT(*) AS n FROM defects_weekly WHERE source = 'csv'"),
    roster: await one('SELECT COUNT(*) AS n FROM roster'),
    sopTraining: await one('SELECT COUNT(*) AS n FROM sop_training'),
    // Station scores only: the per-part scores are never loaded (their risks span 0.33-0.35, too narrow to rank).
    mlStations: await one('SELECT COUNT(*) AS n FROM ml_station_scores'),
  };
}

/**
 * Imports stuck in RECEIVING (the browser closed mid-upload): no chunk arrived for 24 hours. Deletes
 * their staged chunks and the import row. before: 'YYYY-MM-DD HH:MM:SS' (UTC). Returns the ids.
 */
export async function deleteStaleReceiving(before) {
  const r = await run("SELECT id FROM imports WHERE status = 'RECEIVING' AND updated_at < ? LIMIT 200", [before]);
  const ids = r.rows.map((x) => x.id);
  if (!ids.length) return [];
  const m = ids.map(() => '?').join(', ');
  await run(`DELETE FROM import_chunks WHERE import_id IN (${m})`, ids);
  await run(`DELETE FROM imports WHERE status = 'RECEIVING' AND id IN (${m})`, ids);
  return ids;
}
