// "Undo import" (M7): removes the rows of one import batch (a line-data file with its defects file,
// or any single import), then re-checks the signals recorded at the stations it touched.
//
//   1. Delete the batch's rows (line data, defects, roster, training, SOP changes), and defect rows
//      left without line data at those stations.
//   2. Re-run detection over the weeks already evaluated, from the earliest recorded signal: a
//      signal it no longer finds is DISMISSED.
//   3. A CAPA whose signals are all dismissed (it came only from that batch's data), or that the
//      batch created (fixtures), is closed in Jira with a comment and marked UNDONE. Jira issues are
//      never deleted. A CAPA that only lost some weeks gets a comment.
//   4. Stations left with no rows are removed (lines too); the others' scanned_through moves back to
//      their latest remaining week, so re-imported weeks are evaluated again.
//
// Runs as the app in the job queue, one job at a time with every other database job.

import { userMessage } from '../lib/plainError.js';
import * as sqlDb from '../db/undoQueries.js';
import { setSetting } from '../db/queries.js';
import { buildSeries, detectStation } from '../engine/detection.js';
import { capaJiraClient } from '../jira/capa.js';
import { STAGE, undoneComment } from '../jira/capaText.js';
import { exclusionsFor, loadConfig, signalId } from './detect.js';
import { todayUtc } from '../lib/asOf.js';

const HISTORY_DAYS = 728;
const OPEN_DONE = new Set([STAGE.UNDONE, STAGE.DELETED, STAGE.CLOSED]);

const defaultDeps = () => ({
  db: sqlDb,
  jira: capaJiraClient,
  loadConfig: () => loadConfig(),
  saveRun: (run) => setSetting('undo.lastRun', JSON.stringify(run)),
  today: todayUtc,
  now: () => new Date().toISOString(),
});

const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Signals at one station that detection still finds over the weeks it has evaluated. */
function stillFound(station, production, defects, capas, signals, cfg) {
  const until = station.scannedThrough;
  if (!until) return new Set();
  const rows = production.filter((p) => p.week <= until);
  if (!rows.length) return new Set();
  const series = buildSeries(rows, defects.filter((d) => d.week <= until));
  const owners = new Set(signals.map((s) => s.capaKey).filter(Boolean));
  const result = detectStation(series, {
    minExpected: cfg.minExpected,
    baselineWeeks: cfg.baselineWeeks,
    reportFrom: signals.map((s) => s.weekStart).sort()[0],
    exclude: exclusionsFor(capas.filter((c) => !owners.has(c.issueKey))),
  });
  return new Set(result.signals.map((s) => signalId(station.id, s.shift, s.seriesCode, s.weekStart)));
}

export async function undoImportJob({ batchId }, deps = defaultDeps()) {
  const { db, jira } = deps;
  const summary = {
    at: deps.now(), batchId, status: 'DONE', deleted: {}, dismissed: [], closed: [], commented: [],
    stationsRemoved: 0, linesRemoved: 0, errors: [], message: '',
  };
  const imports = await db.importsOfBatch(batchId);
  if (!imports.length) {
    summary.status = 'NOT_FOUND';
    summary.message = 'No import with that batch id.';
    await deps.saveRun(summary);
    return summary;
  }
  const files = imports.map((i) => i.fileName ?? i.kind);
  const cfg = await deps.loadConfig();

  // 1. Rows.
  const touched = await db.batchStationIds(batchId);
  summary.deleted = await db.deleteBatchRows(batchId);
  // A "Replace roster" import made the operators missing from its file inactive: they are active again.
  if (db.reactivateRoster) summary.deleted.rosterReactivated = await db.reactivateRoster(batchId);
  summary.deleted.orphanDefects = await db.deleteOrphanDefects(touched);

  // 2. Signals.
  const stations = (await db.loadStations()).filter((s) => touched.includes(s.id));
  const capas = await db.loadCapas();
  // Dismissed signals stay in the list, so an undo run again after a Jira error still closes the CAPA.
  const signals = (await db.loadSignalsForStations(touched)).filter((s) => ['CAPA', 'ATTACHED', 'WATCH', 'REVIEW', 'DISMISSED'].includes(s.status));
  const newlyDismissed = new Set();
  const today = deps.today();
  for (const station of stations) {
    const mine = signals.filter((s) => s.stationId === station.id && s.status !== 'DISMISSED');
    if (!mine.length) continue;
    const from = addDays(mine.map((s) => s.weekStart).sort()[0], -HISTORY_DAYS);
    const [production, defects] = await Promise.all([db.loadProduction([station.id], from, station.scannedThrough ?? today), db.loadDefects([station.id], from, station.scannedThrough ?? today)]);
    const found = stillFound(station, production, defects, capas.filter((c) => c.stationId === station.id), mine, cfg);
    for (const s of mine.filter((x) => !found.has(x.id))) {
      await db.updateSignal(s.id, { status: 'DISMISSED', capaKey: s.capaKey });
      s.status = 'DISMISSED';
      newlyDismissed.add(s.id);
      summary.dismissed.push({ station: station.code, week: s.weekStart, series: s.seriesCode, capaKey: s.capaKey ?? null });
    }
  }

  // 3. CAPAs. One to close is marked UNDO_PENDING before Jira is called, so if Jira fails, undoing
  // again finishes it even though the batch's rows (and maybe its stations) are already gone.
  const pending = (c) => c.outcome === 'UNDO_PENDING';
  for (const capa of capas.filter((c) => !OPEN_DONE.has(c.stage) || pending(c))) {
    const own = signals.filter((s) => s.capaKey === capa.issueKey);
    const gone = own.filter((s) => s.status === 'DISMISSED');
    const fromBatch = capa.batchId === batchId;
    try {
      if (pending(capa) || fromBatch || (own.length && gone.length === own.length)) {
        await db.updateCapa(capa.issueKey, { stage: STAGE.UNDONE, outcome: 'UNDO_PENDING', closedOn: today });
        const reason = fromBatch
          ? 'This CAPA was created with that import, so ClosedLoop closes it. Nothing was deleted in Jira.'
          : !gone.length
            ? 'Without that data its spike no longer signals, so ClosedLoop closes this CAPA. Nothing was deleted in Jira.'
            : `Without that data the spike ${gone.length === 1 ? 'week no longer signals' : `weeks (${[...new Set(gone.map((s) => s.weekStart))].sort().join(', ')}) no longer signal`}, so ClosedLoop closes this CAPA. Nothing was deleted in Jira.`;
        await jira.addComment(capa.issueKey, undoneComment({ fileNames: files, reason }));
        await jira.transitionToCategory(capa.issueKey, 'done');
        await jira.mergeProperty(capa.issueKey, { stage: STAGE.UNDONE });
        await db.updateCapa(capa.issueKey, { outcome: 'UNDONE' });
        summary.closed.push(capa.issueKey);
      } else if (gone.some((s) => newlyDismissed.has(s.id))) {
        const weeks = [...new Set(gone.filter((s) => newlyDismissed.has(s.id)).map((s) => s.weekStart))].sort();
        await jira.addComment(capa.issueKey, undoneComment({
          fileNames: files,
          reason: `The signal(s) of the week(s) of ${weeks.join(', ')} no longer hold and were dismissed. The CAPA stays open: its other signals still hold.`,
        }));
        summary.commented.push(capa.issueKey);
      }
    } catch (e) {
      console.error(`[undo] ${capa.issueKey}: ${e.message}`);
      summary.errors.push({ key: capa.issueKey, message: userMessage(e, `updating ${capa.issueKey}`) });
    }
  }

  // 4. Stations.
  const empty = await db.emptyStations(touched);
  const removed = await db.deleteStations(empty);
  summary.stationsRemoved = removed.stations;
  summary.linesRemoved = removed.lines;
  const latest = await db.latestWeeks(touched.filter((id) => !empty.includes(id)));
  for (const station of stations.filter((s) => !empty.includes(s.id))) {
    const keep = latest.get(station.id);
    if (station.scannedThrough && (!keep || keep < station.scannedThrough)) await db.setScannedThrough(station.id, keep);
  }

  const rows = Object.entries(summary.deleted).reduce((n, [, v]) => n + v, 0);
  summary.status = summary.errors.length ? 'ERRORS' : 'DONE';
  summary.message = `Removed ${rows} rows of ${files.join(' + ')}`
    + `${summary.dismissed.length ? `; ${summary.dismissed.length} signal(s) dismissed` : ''}`
    + `${summary.closed.length ? `; closed ${summary.closed.join(', ')}` : ''}`
    + `${summary.stationsRemoved ? `; ${summary.stationsRemoved} empty station(s) removed` : ''}.`
    + `${summary.errors.length ? ` Jira errors on ${summary.errors.map((e) => e.key).join(', ')}: try Undo again.` : ''}`;
  if (summary.errors.length) await db.setBatchStatus(batchId, 'DONE');
  else await db.markBatchUndone(batchId, summary.message);
  await deps.saveRun(summary);
  console.log(`[undo] batch ${batchId}: ${summary.message}`);
  return summary;
}
