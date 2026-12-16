// Forge SQL access for "Undo import" (M7). Removes the rows tagged with one import batch and tidies
// up what that leaves behind. The undo job takes this module as its `db`; tests pass a stand-in.

import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';

export {
  loadStations, loadProduction, loadDefects, loadCapas, updateCapa, updateSignal, setScannedThrough,
  loadSignalsForStations,
} from './detectionQueries.js';
export { getImport, reactivateRoster } from './importQueries.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();
const marks = (n) => Array.from({ length: n }, () => '?').join(', ');
const affected = (r) => Number(r?.rows?.affectedRows ?? 0);

/** The imports of a batch: [{ id, kind, fileName, status }]. */
export async function importsOfBatch(batchId) {
  const r = await run('SELECT id, kind, file_name, status, batch_id, demo FROM imports WHERE batch_id = ? OR (batch_id IS NULL AND id = ?)', [batchId, batchId]);
  return r.rows.map((x) => ({
    id: x.id, kind: x.kind, fileName: x.file_name, status: x.status, batchId: x.batch_id ?? null, demo: x.demo === true || Number(x.demo) === 1,
  }));
}

/** Stations with rows of this batch (line data, defects or roster). */
export async function batchStationIds(batchId) {
  const ids = new Set();
  for (const table of ['production_weekly', 'defects_weekly', 'roster']) {
    const r = await run(`SELECT DISTINCT station_id FROM ${table} WHERE batch_id = ?`, [batchId]);
    for (const x of r.rows) ids.add(x.station_id);
  }
  return [...ids];
}

/** Shift brief pages ClosedLoop published for this batch's SOP changes (deleted with the batch). */
export async function briefPagesOfBatch(batchId) {
  const r = await run('SELECT brief_page_id FROM sop_changes WHERE batch_id = ? AND brief_page_id IS NOT NULL', [batchId]);
  return r.rows.map((x) => x.brief_page_id);
}

/** Audit pack pages ClosedLoop wrote for this batch's CAPAs (deleted with the batch). */
export async function auditPagesOfBatch(batchId) {
  const r = await run('SELECT page_id FROM audit_packs WHERE batch_id = ? AND page_id IS NOT NULL', [batchId]);
  return r.rows.map((x) => x.page_id);
}

/** Deletes every row tagged with the batch. Returns counts per table. */
export async function deleteBatchRows(batchId) {
  const out = {};
  for (const table of ['production_weekly', 'defects_weekly', 'roster', 'sop_training', 'sop_changes', 'training', 'root_cause_proposals', 'audit_packs']) {
    out[table] = affected(await run(`DELETE FROM ${table} WHERE batch_id = ?`, [batchId]));
  }
  return out;
}

/** Defect rows left without line data for their station-week-shift (a breakdown needs parts made). */
export async function deleteOrphanDefects(stationIds) {
  if (!stationIds.length) return 0;
  const r = await run(
    `DELETE d FROM defects_weekly d LEFT JOIN production_weekly p
       ON p.station_id = d.station_id AND p.week_start = d.week_start AND p.shift = d.shift
     WHERE d.station_id IN (${marks(stationIds.length)}) AND p.station_id IS NULL`,
    stationIds,
  );
  return affected(r);
}

/** Latest week with line data per station: Map(id -> week or null). */
export async function latestWeeks(stationIds) {
  const out = new Map(stationIds.map((id) => [id, null]));
  if (!stationIds.length) return out;
  const r = await run(
    `SELECT station_id, MAX(week_start) AS w FROM production_weekly WHERE station_id IN (${marks(stationIds.length)}) GROUP BY station_id`,
    stationIds,
  );
  for (const x of r.rows) out.set(x.station_id, x.w ? String(x.w instanceof Date ? x.w.toISOString() : x.w).slice(0, 10) : null);
  return out;
}

/** Of these stations, the ones with no line data, defects or roster rows left. */
export async function emptyStations(stationIds) {
  if (!stationIds.length) return [];
  const r = await run(
    `SELECT s.id FROM stations s WHERE s.id IN (${marks(stationIds.length)})
       AND NOT EXISTS (SELECT 1 FROM production_weekly p WHERE p.station_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM defects_weekly d WHERE d.station_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM roster o WHERE o.station_id = s.id)`,
    stationIds,
  );
  return r.rows.map((x) => x.id);
}

/** Deletes stations (and their signals), then lines left without a station. */
export async function deleteStations(stationIds) {
  if (!stationIds.length) return { stations: 0, lines: 0 };
  await run(`DELETE FROM signals WHERE station_id IN (${marks(stationIds.length)})`, stationIds);
  const stations = affected(await run(`DELETE FROM stations WHERE id IN (${marks(stationIds.length)})`, stationIds));
  const lines = affected(await run('DELETE l FROM `lines` l LEFT JOIN stations s ON s.line_id = l.id WHERE s.id IS NULL'));
  return { stations, lines };
}

export async function markBatchUndone(batchId, message) {
  await run(
    "UPDATE imports SET status = 'UNDONE', message = ?, updated_at = ? WHERE batch_id = ? OR (batch_id IS NULL AND id = ?)",
    [message, nowUtc(), batchId, batchId],
  );
}

export async function setBatchStatus(batchId, status) {
  await run('UPDATE imports SET status = ?, updated_at = ? WHERE batch_id = ? OR (batch_id IS NULL AND id = ?)', [status, nowUtc(), batchId, batchId]);
}
