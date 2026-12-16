// Uploaded ML station scores: ml_score_versions (every version, rows as JSON by station code) and
// ml_score_events (each change: upload or switch, who and when). Real data: never tagged demo, never
// touched by Remove demo data or Undo. "Delete version" (admins) is a soft delete, so the history keeps its line. The demo factory's bundled scores stay in ml_station_scores.

import { randomUUID } from 'node:crypto';
import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const date = (v) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);
const ts = (v) => (v ? (v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : String(v).slice(0, 19)) : null);

function version(x, withRows = false) {
  return {
    id: x.id,
    version: Number(x.version),
    active: Boolean(Number(x.active)),
    mcc: Number(x.model_mcc),
    rowsScored: Number(x.rows_scored),
    trainedFrom: date(x.trained_from),
    trainedTo: date(x.trained_to),
    stations: Number(x.station_count),
    card: x.card_json ? JSON.parse(x.card_json) : null,
    fileName: x.file_name ?? null,
    uploadedBy: x.uploaded_by,
    uploadedAt: ts(x.uploaded_at),
    deleted: Boolean(x.deleted_at),
    ...(withRows ? { rows: JSON.parse(x.rows_json) } : {}),
  };
}

const COLS = 'id, version, active, model_mcc, rows_scored, trained_from, trained_to, station_count, card_json, file_name, uploaded_by, uploaded_at, deleted_at';

/** Uploaded versions, newest first (without rows); deleted ones only with includeDeleted (for numbers and history). */
export async function listVersions({ includeDeleted = false } = {}) {
  const r = await run(`SELECT ${COLS} FROM ml_score_versions ${includeDeleted ? '' : 'WHERE deleted_at IS NULL '}ORDER BY version DESC LIMIT 50`);
  return r.rows.map((x) => version(x));
}

/** The active uploaded version with its rows, or null. */
export async function activeVersionWithRows() {
  const r = await run(`SELECT ${COLS}, rows_json FROM ml_score_versions WHERE active = TRUE LIMIT 1`);
  return r.rows[0] ? version(r.rows[0], true) : null;
}

/** The last changes, newest first. */
export async function listEvents(limit = 10) {
  const r = await run(`SELECT id, action, version_id, previous_version_id, account_id, at FROM ml_score_events ORDER BY at DESC, id DESC LIMIT ${Math.max(1, Math.min(50, Number(limit) || 10))}`);
  return r.rows.map((x) => ({ id: x.id, action: x.action, versionId: x.version_id ?? null, previousVersionId: x.previous_version_id ?? null, accountId: x.account_id, at: ts(x.at) }));
}

async function addEvent(action, versionId, previousVersionId, accountId) {
  await run('INSERT INTO ml_score_events (id, action, version_id, previous_version_id, account_id, at) VALUES (?, ?, ?, ?, ?, ?)',
    [randomUUID(), action, versionId, previousVersionId, accountId, nowUtc()]);
}

/** Saves a checked upload as the new active version (the previous one stays, inactive). */
export async function saveVersion({ version: number, summary, rows, card, fileName, accountId }) {
  const before = await activeVersionWithRows();
  const id = randomUUID();
  await run('UPDATE ml_score_versions SET active = FALSE WHERE active = TRUE');
  await run(
    `INSERT INTO ml_score_versions (id, version, active, model_mcc, rows_scored, trained_from, trained_to, station_count, rows_json, card_json, file_name, uploaded_by, uploaded_at, demo)
     VALUES (?, ?, TRUE, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE)`,
    [id, number, summary.mcc, summary.rowsScored, summary.trainedFrom, summary.trainedTo, rows.length, JSON.stringify(rows),
      card ? JSON.stringify(card) : null, fileName ? String(fileName).slice(0, 255) : null, accountId, nowUtc()],
  );
  await addEvent('UPLOADED', id, before?.id ?? null, accountId);
  return id;
}

/** Makes this version active (targetId null: no uploaded scores). */
export async function switchVersion(targetId, accountId) {
  const before = await activeVersionWithRows();
  await run('UPDATE ml_score_versions SET active = FALSE WHERE active = TRUE');
  if (targetId) await run('UPDATE ml_score_versions SET active = TRUE WHERE id = ?', [targetId]);
  await addEvent('SWITCHED', targetId, before?.id ?? null, accountId);
}

/** "Delete version": clears the rows and marks it deleted (its number, MCC and dates stay for the history). */
export async function deleteVersion(id, accountId) {
  const before = await activeVersionWithRows();
  await run("UPDATE ml_score_versions SET active = FALSE, rows_json = '[]', deleted_at = ? WHERE id = ? AND deleted_at IS NULL", [nowUtc(), id]);
  await addEvent('DELETED', id, before?.id ?? null, accountId);
}

/** Is real (uploaded) scoring active? The demo factory loads its bundled scores only when not. */
export async function realScoresActive() {
  const r = await run('SELECT 1 FROM ml_score_versions WHERE active = TRUE LIMIT 1');
  return r.rows.length > 0;
}

/** The demo factory's bundled scores in use (ml_station_scores rows), summarised for the card. */
export async function demoScoresSummary() {
  const r = await run('SELECT COUNT(*) AS n, MAX(model_mcc) AS mcc, MAX(rows_scored) AS rows_scored, MIN(trained_from) AS f, MAX(trained_to) AS t FROM ml_station_scores');
  const x = r.rows[0];
  return Number(x?.n ?? 0) ? { stations: Number(x.n), mcc: Number(x.mcc), rowsScored: Number(x.rows_scored), trainedFrom: date(x.f), trainedTo: date(x.t) } : null;
}
