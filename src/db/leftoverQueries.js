// Forge SQL for the dev-only "Remove test leftovers": rows that earlier milestone tests left behind
// and that "Remove demo data" does not touch because they are not tagged demo. Never touches a demo row.

import { sql } from '@forge/sql';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
const affected = (r) => Number(r?.rows?.affectedRows ?? 0);

// A station is "empty" when no line data is left on it (its imports were undone).
const EMPTY_STATIONS = `SELECT s.id, s.code FROM stations s
  WHERE s.demo = FALSE
    AND NOT EXISTS (SELECT 1 FROM production_weekly p WHERE p.station_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM defects_weekly d WHERE d.station_id = s.id)`;

// Imports from before batch tracking (M4 tests) have no batch id, so Undo cannot remove them; their
// line rows have none either. Stations left with only such rows become empty once they go.
const PRE_BATCH_IMPORTS = "SELECT id, file_name, rows_total FROM imports WHERE demo = FALSE AND batch_id IS NULL AND status <> 'UNDONE' ORDER BY created_at";
const PRE_BATCH_STATIONS = `SELECT s.id, s.code FROM stations s
  WHERE s.demo = FALSE
    AND EXISTS (SELECT 1 FROM production_weekly p WHERE p.station_id = s.id AND p.demo = FALSE AND p.batch_id IS NULL)
    AND NOT EXISTS (SELECT 1 FROM production_weekly p WHERE p.station_id = s.id AND (p.demo = TRUE OR p.batch_id IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM defects_weekly d WHERE d.station_id = s.id AND (d.demo = TRUE OR d.batch_id IS NOT NULL))`;

export async function leftoverInventory() {
  const capas = (await run('SELECT issue_key, station_code, stage FROM capas WHERE demo = FALSE ORDER BY issue_key')).rows
    .map((x) => ({ key: x.issue_key, station: x.station_code, stage: x.stage }));
  const keys = capas.map((c) => c.key);
  const count = async (table) => (keys.length
    ? Number((await run(`SELECT COUNT(*) AS n FROM ${table} WHERE demo = FALSE AND capa_key IN (${marks(keys.length)})`, keys)).rows[0]?.n ?? 0)
    : 0);
  const taskKeys = keys.length
    ? (await run(`SELECT DISTINCT task_key FROM training WHERE task_key IS NOT NULL AND demo = FALSE AND capa_key IN (${marks(keys.length)})`, keys)).rows.map((x) => x.task_key)
    : [];
  const stations = (await run(EMPTY_STATIONS)).rows.map((x) => ({ id: x.id, code: x.code }));
  const imports = (await run("SELECT id, file_name, status FROM imports WHERE demo = FALSE AND status = 'UNDONE' ORDER BY created_at")).rows
    .map((x) => ({ id: x.id, file: x.file_name }));
  const n = async (query) => Number((await run(query)).rows[0]?.n ?? 0);
  const preBatch = {
    imports: (await run(PRE_BATCH_IMPORTS)).rows.map((x) => ({ id: x.id, file: x.file_name, rows: Number(x.rows_total ?? 0) })),
    stations: (await run(PRE_BATCH_STATIONS)).rows.map((x) => ({ id: x.id, code: x.code })),
    production: await n('SELECT COUNT(*) AS n FROM production_weekly WHERE demo = FALSE AND batch_id IS NULL'),
    defects: await n('SELECT COUNT(*) AS n FROM defects_weekly WHERE demo = FALSE AND batch_id IS NULL'),
  };
  return {
    capas, taskKeys, stations, imports, preBatch,
    rows: { verdicts: await count('verdicts'), training: await count('training'), sop_changes: await count('sop_changes'), root_cause_proposals: await count('root_cause_proposals') },
  };
}

/** Deletes what leftoverInventory listed (children first). Returns counts per table. */
export async function deleteLeftovers({ capaKeys, stationIds, importIds, preBatchImportIds = [], preBatchRows = false }) {
  const out = {};
  const del = async (name, query, params) => { out[name] = (out[name] ?? 0) + affected(await run(query, params)); };
  if (preBatchRows) {
    await del('defects_weekly', 'DELETE FROM defects_weekly WHERE demo = FALSE AND batch_id IS NULL', []);
    await del('production_weekly', 'DELETE FROM production_weekly WHERE demo = FALSE AND batch_id IS NULL', []);
  }
  if (preBatchImportIds.length) {
    const m = marks(preBatchImportIds.length);
    await del('import_chunks', `DELETE FROM import_chunks WHERE import_id IN (${m})`, preBatchImportIds);
    await del('imports', `DELETE FROM imports WHERE demo = FALSE AND batch_id IS NULL AND id IN (${m})`, preBatchImportIds);
  }
  if (capaKeys.length) {
    const m = marks(capaKeys.length);
    for (const t of ['verdicts', 'training', 'root_cause_proposals', 'sop_changes', 'audit_packs']) {
      await del(t, `DELETE FROM ${t} WHERE demo = FALSE AND capa_key IN (${m})`, capaKeys);
    }
    await del('signals', `DELETE FROM signals WHERE demo = FALSE AND capa_key IN (${m})`, capaKeys);
    await del('capas', `DELETE FROM capas WHERE demo = FALSE AND issue_key IN (${m})`, capaKeys);
  }
  if (stationIds.length) {
    const m = marks(stationIds.length);
    await del('signals', `DELETE FROM signals WHERE demo = FALSE AND station_id IN (${m})`, stationIds);
    await del('roster', `DELETE FROM roster WHERE demo = FALSE AND station_id IN (${m})`, stationIds);
    await del('ml_station_scores', `DELETE FROM ml_station_scores WHERE station_id IN (${m})`, stationIds);
    await del('stations', `DELETE FROM stations s WHERE s.demo = FALSE AND s.id IN (${m})
      AND NOT EXISTS (SELECT 1 FROM production_weekly p WHERE p.station_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM defects_weekly d WHERE d.station_id = s.id)`, stationIds);
  }
  await del('lines', 'DELETE l FROM `lines` l LEFT JOIN stations s ON s.line_id = l.id WHERE l.demo = FALSE AND s.id IS NULL', []);
  if (importIds.length) {
    const m = marks(importIds.length);
    await del('import_chunks', `DELETE FROM import_chunks WHERE import_id IN (${m})`, importIds);
    await del('imports', `DELETE FROM imports WHERE demo = FALSE AND status = 'UNDONE' AND id IN (${m})`, importIds);
  }
  return out;
}
