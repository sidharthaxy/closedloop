// Forge SQL access for the demo factory (M8): its past decisions, and "Remove demo data", which
// deletes every row tagged demo = TRUE or with the demo batch id. The demo jobs take this module as
// their `db`; tests pass an in-memory stand-in.

import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
const affected = (r) => Number(r?.rows?.affectedRows ?? 0);

/** A past SOP change of the demo plant, approved and published on its date (a history row, demo = TRUE). */
export async function insertHistorySopChange(c) {
  await run(
    `INSERT INTO sop_changes (id, capa_key, page_id, base_version, step_no, before_text, after_text, reason, evidence_json,
                              status, decided_by, decided_at, reject_reason, demo, sop_code, new_version, published_on, batch_id)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'APPROVED', NULL, ?, NULL, TRUE, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = id`,
    [c.id, c.capaKey, c.pageId, c.baseVersion, c.stepNo, c.afterText, c.reason, `${c.publishedOn} 00:00:00`,
      c.sopCode, c.newVersion, c.publishedOn, c.batchId],
  );
}

/** Issue keys of the demo CAPAs. */
export async function demoCapaKeys(batchId) {
  const r = await run('SELECT issue_key FROM capas WHERE batch_id = ? OR demo = TRUE', [batchId]);
  return r.rows.map((x) => x.issue_key);
}

/** Training task issues ClosedLoop created for demo CAPAs. */
export async function demoTaskKeys(batchId, capaKeys) {
  const keys = capaKeys.length ? ` OR capa_key IN (${marks(capaKeys.length)})` : '';
  const r = await run(`SELECT DISTINCT task_key FROM training WHERE task_key IS NOT NULL AND (batch_id = ? OR demo = TRUE${keys})`, [batchId, ...capaKeys]);
  return r.rows.map((x) => x.task_key);
}

/** Shift brief pages ClosedLoop published for demo CAPAs. */
export async function demoBriefPages(batchId, capaKeys) {
  const keys = capaKeys.length ? ` OR capa_key IN (${marks(capaKeys.length)})` : '';
  const r = await run(`SELECT brief_page_id FROM sop_changes WHERE brief_page_id IS NOT NULL AND (batch_id = ? OR demo = TRUE${keys})`, [batchId, ...capaKeys]);
  return r.rows.map((x) => x.brief_page_id);
}

/** Audit pack pages ClosedLoop wrote for demo CAPAs (deleted with the demo, as the user). */
export async function demoAuditPages(batchId, capaKeys) {
  const keys = capaKeys.length ? ` OR capa_key IN (${marks(capaKeys.length)})` : '';
  const r = await run(`SELECT page_id FROM audit_packs WHERE page_id IS NOT NULL AND (batch_id = ? OR demo = TRUE${keys})`, [batchId, ...capaKeys]);
  return r.rows.map((x) => x.page_id);
}

/** Rows still tagged demo (a quick "is demo data here?" for the Demo tab and the load check). */
export async function demoRowCount() {
  const r = await run('SELECT (SELECT COUNT(*) FROM production_weekly WHERE demo = TRUE) + (SELECT COUNT(*) FROM capas WHERE demo = TRUE) + (SELECT COUNT(*) FROM stations WHERE demo = TRUE) AS n');
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * Deletes every demo row: by the CAPAs' keys, the batch id and demo = TRUE. Children first, so a
 * second run after a failure finds what is left. Returns counts per table.
 */
export async function deleteDemoRows(batchId, capaKeys) {
  const out = {};
  const del = async (name, query, params) => { out[name] = (out[name] ?? 0) + affected(await run(query, params)); };
  const byKey = (col) => (capaKeys.length ? ` OR ${col} IN (${marks(capaKeys.length)})` : '');
  await del('verdicts', `DELETE FROM verdicts WHERE demo = TRUE${byKey('capa_key')}`, capaKeys);
  for (const table of ['training', 'root_cause_proposals', 'sop_changes', 'audit_packs']) {
    await del(table, `DELETE FROM ${table} WHERE batch_id = ? OR demo = TRUE${byKey('capa_key')}`, [batchId, ...capaKeys]);
  }
  await del('signals', 'DELETE g FROM signals g LEFT JOIN stations s ON s.id = g.station_id WHERE g.demo = TRUE OR s.demo = TRUE', []);
  await del('capas', 'DELETE FROM capas WHERE batch_id = ? OR demo = TRUE', [batchId]);
  for (const table of ['production_weekly', 'defects_weekly', 'roster', 'sop_training']) {
    await del(table, `DELETE FROM ${table} WHERE batch_id = ? OR demo = TRUE`, [batchId]);
  }
  await del('ml_station_scores', 'DELETE FROM ml_station_scores WHERE demo = TRUE', []);
  await del('import_chunks', 'DELETE c FROM import_chunks c JOIN imports i ON i.id = c.import_id WHERE i.batch_id = ? OR i.demo = TRUE', [batchId]);
  await del('imports', 'DELETE FROM imports WHERE batch_id = ? OR demo = TRUE', [batchId]);
  await del('stations', 'DELETE FROM stations WHERE demo = TRUE OR batch_id = ?', [batchId]);
  await del('lines', 'DELETE l FROM `lines` l LEFT JOIN stations s ON s.line_id = l.id WHERE l.demo = TRUE AND s.id IS NULL', []);
  return out;
}

/** ML station scores bundled with the app (ml/ml_station_scores.csv), tagged demo. */
export async function insertMlScores(rows) {
  for (const x of rows) {
    await run(
      `INSERT INTO ml_station_scores (station_id, shap_share, model_mcc, rows_scored, trained_from, trained_to, demo)
       VALUES (?, ?, ?, ?, ?, ?, TRUE)
       ON DUPLICATE KEY UPDATE shap_share = VALUES(shap_share), model_mcc = VALUES(model_mcc), rows_scored = VALUES(rows_scored),
         trained_from = VALUES(trained_from), trained_to = VALUES(trained_to), demo = TRUE`,
      [x.stationId, x.shapShare, x.modelMcc ?? null, x.rowsScored ?? null, x.trainedFrom ?? null, x.trainedTo ?? null],
    );
  }
}

export { nowUtc };
