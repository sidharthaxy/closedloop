// rank-stations: the stations of a line ranked by ML SHAP share when the notebook's scores are
// loaded (with model MCC, rows scored and training range), otherwise by plain failure rate. Says
// which one it used. Reads production_weekly, defects_weekly and the scores in use: the active
// uploaded version (ml_score_versions), else the demo factory's bundled ml_station_scores.

import * as sqlDb from '../db/agentQueries.js';
import { action, fail, workingDate } from './common.js';
import { agentJira } from '../jira/agentJira.js';
import { capaStatus } from '../lib/capaStatus.js';
import { addDays, lineCode, rankStations, truthy } from './views.js';

export async function rankStationsBody(payload, _ctx, db = sqlDb, when = workingDate, jira = null) {
  const line = lineCode(payload.line);
  if (!line) return fail('BAD_LINE', `"${payload.line ?? ''}" is not a line. Use a line code such as L2 or "Line 2".`);
  const weeks = Math.max(1, Math.min(26, Math.trunc(Number(payload.weeks)) || 4));
  const { asOf, simDate } = await when();
  const stations = await db.stationsOfLine(line);
  if (!stations.length) return fail('NO_SUCH_LINE', `No stations found for line ${line}. Import line data on the Data tab first.`);
  const ids = stations.map((s) => s.id);
  const latest = await db.latestWeekOf(ids, asOf);
  if (!latest) return fail('NO_DATA', `Line ${line} has no line data up to ${asOf}.`);
  // The window ends at the latest week with data, so "this month" means the last `weeks` weeks of data.
  const from = addDays(latest, -7 * (weeks - 1));
  const prevFrom = addDays(from, -56);
  const prevTo = addDays(from, -7);
  const [now, prev, defects, ml, allCapas] = await Promise.all([
    db.productionTotals(ids, from, latest), db.productionTotals(ids, prevFrom, prevTo), db.defectTotals(ids, from, latest), db.activeMlScores(stations),
    db.loadCapas(),
  ]);
  const capas = allCapas.filter((c) => ids.includes(c.stationId) && !['UNDONE', 'DELETED'].includes(c.stage));
  const jiraStatus = jira && capas.length ? await jira.issueStatuses(capas.map((c) => c.issueKey)) : {};
  const ranked = rankStations({ line, from, to: latest, stations, now, prev, defects, ml: ml.rows, mlSource: { source: ml.source, version: ml.version, uploadedAt: ml.uploadedAt ?? null }, asOf, includeLowVolume: truthy(payload.includeLowVolume) });
  return {
    ...withCapas(ranked, capas, jiraStatus),
    weeks,
    comparedWith: { from: prevFrom, to: prevTo, note: 'previous8WeeksPer100 is the same station over the 8 weeks before the window' },
    simulatedDate: simDate ?? null,
  };
}

/** Each ranked station gets its CAPAs with their status (open or closed, from Jira as the user sees it). */
export function withCapas(ranked, capas, jiraStatus) {
  const of = (code) => capas.filter((c) => c.stationCode === code).map((c) => ({
    capaKey: c.issueKey, shift: c.shift, defectCode: c.defectCode ?? 'QC_FAIL', status: capaStatus(c, [], jiraStatus[c.issueKey] ?? null),
  }));
  const listed = new Set(ranked.ranked.map((r) => r.station));
  return {
    ...ranked,
    ranked: ranked.ranked.map((r) => ({ ...r, capas: of(r.station) })),
    // CAPAs on the line's other stations (low volume, not scored), so the agent never guesses their status.
    otherCapas: capas.filter((c) => !listed.has(c.stationCode)).map((c) => ({ station: c.stationCode, ...of(c.stationCode).find((x) => x.capaKey === c.issueKey) })),
    capaStatusNote: 'Open or closed comes from each CAPA\'s status (Jira, as you see it). State a CAPA as open or closed only from status.isOpen.',
  };
}

export const rankStationsAction = action('rank-stations', (p, c) => rankStationsBody(p, c, sqlDb, workingDate, agentJira));
