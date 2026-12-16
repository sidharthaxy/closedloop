// Detection job (M4): reads line data, finds signals (src/engine/detection.js), opens CAPA issues in
// Jira or attaches signals to the open CAPA with the same station and defect code.
//
// Runs in the job queue after each line-data or defects import, and from "Run detection" on the
// Data tab and from the daily trigger (M7), always as of the working date (src/lib/asOf.js). One job at a time per installation ('db' concurrency key).
//
// Each station's weeks are evaluated once: stations.scanned_through records the last week done, and
// moves only after every signal of the station has been handled. Signal ids are derived from
// station, shift, series and week, so a retried or repeated run never records a signal twice.
//
// If a run stops between claiming a CAPA (signal status OPENING) and recording it, the next run
// looks for the Jira issue by the signal id in its `closedloop` property: found, the CAPA row is
// recorded; not found, the claim is dropped and the station's weeks are evaluated again.

import { userMessage } from '../lib/plainError.js';
import { createHash } from 'node:crypto';
import * as sqlDb from '../db/detectionQueries.js';
import { getSetting, setSetting } from '../db/queries.js';
import { getAsOf, getSimDate } from '../lib/asOf.js';
import {
  DETECTION_DEFAULTS, TOTAL, buildSeries, detectStation, planActions,
} from '../engine/detection.js';
import {
  STAGE, attachComment, capaDescription, capaProperty, capaSummary, correctedClosedComment,
} from '../jira/capaText.js';
import { capaJiraClient } from '../jira/capa.js';

const HISTORY_DAYS = 728; // two years of weeks: enough for any baseline and long spike
const MAX_RETRIES = 2;
const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const signalId = (stationId, shift, seriesCode, weekStart) =>
  createHash('sha1').update(`${stationId}|${shift}|${seriesCode}|${weekStart}`).digest('hex');

/** Detection settings and the CAPA project chosen by Setup. */
export async function loadConfig(get = getSetting) {
  const n = async (k, d) => {
    const v = Number(await get(k));
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  let state = null;
  try {
    state = JSON.parse((await get('setup.state')) ?? 'null');
  } catch (e) {
    state = null;
  }
  return {
    projectKey: (await get('capaProjectKey')) ?? state?.project?.key ?? null,
    issueTypeId: state?.issueTypes?.capa?.id ?? null,
    minExpected: await n('minExpected', DETECTION_DEFAULTS.minExpected),
    baselineWeeks: Math.round(await n('baselineWeeks', DETECTION_DEFAULTS.baselineWeeks)),
  };
}

export const defaultDeps = () => ({
  db: sqlDb,
  jira: capaJiraClient,
  loadConfig: () => loadConfig(),
  saveRun: (run) => setSetting('detection.lastRun', JSON.stringify(run)),
  now: () => new Date().toISOString(),
  asOf: () => getAsOf(),
  simDate: () => getSimDate(),
});

const CLOSED_STAGES = new Set([STAGE.CLOSED, STAGE.DELETED, STAGE.CLOSED_MANUAL, STAGE.UNDONE]);
const isOpen = (c) => !CLOSED_STAGES.has(c.stage);

/** Baseline exclusions at a station: other CAPAs' spike windows and 90-day verification windows. */
export function exclusionsFor(stationCapas) {
  return (code) => stationCapas
    .filter((c) => code === TOTAL || c.defectCode === code || c.effectiveDate)
    .flatMap((c) => {
      const out = [];
      if ((code === TOTAL || c.defectCode === code) && c.spikeStart) out.push({ start: c.spikeStart, end: c.spikeEnd ?? c.spikeStart });
      if (c.effectiveDate) out.push({ start: c.effectiveDate, end: addDays(c.effectiveDate, 90) });
      return out;
    });
}

function signalRow(station, s, status, capaKey) {
  const { id: stationId, code: stationCode } = station;
  return {
    id: s.id,
    stationId,
    defectCode: s.defectCode,
    weekStart: s.weekStart,
    rule: s.rule,
    rate: s.rate,
    baselineRate: s.baseline.p0,
    status,
    capaKey,
    shift: s.shift,
    seriesCode: s.seriesCode,
    parts: s.parts,
    defects: s.defects,
    details: {
      stationCode,
      rules: s.rules,
      expectedDefects: s.expectedDefects,
      ucl3: s.ucl3,
      spikeStart: s.spikeStart,
      baseline: s.baseline,
      capa: s.capa,
    },
    demo: Boolean(station.demo),
  };
}

// A CAPA opened at a demo-factory station is demo data of that station's batch (Remove demo data).
const capaRecord = (issueKey, station, s) => ({
  issueKey,
  stationId: station.id,
  stationCode: station.code ?? s.details?.stationCode ?? null,
  defectCode: s.defectCode,
  shift: s.shift,
  stage: STAGE.INVESTIGATE,
  baselineStart: s.capa.baselineStart,
  baselineEnd: s.capa.baselineEnd,
  n0: s.capa.n0,
  x0: s.capa.x0,
  spikeStart: s.capa.spikeStart,
  spikeEnd: s.capa.spikeEnd,
  spikeN: s.capa.spikeN,
  spikeX: s.capa.spikeX,
  ps: s.capa.ps,
  demo: Boolean(station.demo),
  batchId: station.demo ? station.batchId ?? null : null,
});

const CLOSED_FOR_GOOD = new Set([STAGE.CLOSED, STAGE.CLOSED_MANUAL]);

/**
 * Corrected weeks inside a closed CAPA's data (from its baseline to its close): a comment on the
 * issue says so. The CAPA is never reopened or changed. Returns the issue keys commented on.
 */
export async function noteClosedCorrections(corrections, byCode, capas, asOf, { jira }) {
  const hits = new Map();
  for (const c of corrections) {
    const st = byCode.get(c.station);
    if (!st) continue;
    for (const capa of capas) {
      if (capa.stationId !== st.id || !CLOSED_FOR_GOOD.has(capa.stage)) continue;
      if (c.codes && !c.codes.includes(capa.defectCode)) continue;
      const start = capa.baselineStart ?? capa.spikeStart;
      const end = capa.closedOn ?? asOf;
      if (!start || c.week < start || c.week > end) continue;
      if (!hits.has(capa.issueKey)) hits.set(capa.issueKey, { stationCode: st.code, weeks: new Set(), files: new Set() });
      const h = hits.get(capa.issueKey);
      h.weeks.add(c.week);
      if (c.fileName) h.files.add(c.fileName);
    }
  }
  const done = [];
  for (const [key, h] of hits) {
    try {
      await jira.addComment(key, correctedClosedComment({ stationCode: h.stationCode, weeks: [...h.weeks].sort(), fileNames: [...h.files] }));
      done.push(key);
    } catch (e) {
      console.error(`[detect] could not note the corrected weeks on ${key}: ${e?.message ?? e}`);
    }
  }
  return done;
}

/** Finishes or drops CAPA claims left by a run that stopped half way. */
async function recoverOpeners(cfg, { db, jira }, summary) {
  const opening = await db.loadOpeningSignals();
  const stations = opening.length ? new Map((await db.loadStations()).map((x) => [x.id, x])) : new Map();
  for (const s of opening) {
    const found = await jira.findIssueForSignal(cfg.projectKey, s.id);
    if (found) {
      const sig = { ...s, capa: s.details.capa, baseline: s.details.baseline };
      const station = stations.get(s.stationId) ?? { id: s.stationId, code: s.details?.stationCode ?? null };
      await db.insertCapa(capaRecord(found.key, station, sig));
      await db.updateSignal(s.id, { status: 'CAPA', capaKey: found.key });
      summary.recovered.push(found.key);
    } else {
      // The issue was never created: forget the claim so the station's week is evaluated again.
      await db.deleteSignal(s.id);
      await db.rewindScannedThrough(s.stationId, addDays(s.weekStart, -7));
    }
  }
}

/** Handles one station. Returns the number of weeks evaluated. */
async function detectOne(station, rows, defects, stationCapas, cfg, deps, summary) {
  const { db, jira } = deps;
  const series = buildSeries(rows, defects);
  const exclude = exclusionsFor(stationCapas);
  const result = detectStation(series, {
    minExpected: cfg.minExpected,
    baselineWeeks: cfg.baselineWeeks,
    scannedThrough: station.scannedThrough,
    exclude,
  });
  if (!result.latestWeek || (station.scannedThrough && result.latestWeek <= station.scannedThrough)) return 0;

  const found = result.signals.map((s) => ({ ...s, id: signalId(station.id, s.shift, s.seriesCode, s.weekStart) }));
  const known = found.length ? await db.existingSignalIds(found.map((s) => s.id)) : new Set();
  const fresh = found.filter((s) => !known.has(s.id));

  // Open CAPAs at this station by defect code; one that was deleted in Jira no longer counts.
  const open = new Map();
  for (const c of stationCapas.filter(isOpen)) {
    if (!fresh.some((s) => s.status === 'CAPA' && s.defectCode === c.defectCode)) continue;
    if (await jira.issueExists(c.issueKey)) open.set(c.defectCode, c.issueKey);
    else {
      await db.setCapaStage(c.issueKey, STAGE.DELETED);
      c.stage = STAGE.DELETED;
    }
  }

  // While the time slider has set a simulated date, detection never opens a CAPA: a signal attaches to
  // the open (or reopened) CAPA of the same station and defect code, and otherwise waits as REVIEW.
  // The slider replays weeks a demo already holds; a new issue in the middle of the story is noise.
  const actions = planActions(fresh, open).map((a) => {
    if (!cfg.simulated) return a;
    if (a.type === 'create' || (a.type === 'attach' && a.openerId)) return { type: 'review', signal: a.signal };
    return a;
  });
  const codeRows = (shift, code) => (series.find((x) => x.shift === shift && x.code === code)
    ?? series.find((x) => x.shift === shift && x.code === TOTAL))?.rows ?? [];

  // New CAPAs, each with the signals of the same run that belong to it.
  for (const a of actions.filter((x) => x.type === 'create')) {
    const s = a.signal;
    const members = [s, ...actions.filter((x) => x.type === 'attach' && x.openerId === s.id).map((x) => x.signal)];
    const c = {
      stationId: station.id,
      stationCode: station.code,
      shift: s.shift,
      defectCode: s.defectCode,
      weekStart: s.weekStart,
      numbers: s.capa,
      signals: members,
      signalId: s.id,
      settings: { minExpected: cfg.minExpected, baselineWeeks: cfg.baselineWeeks },
      demo: Boolean(station.demo),
    };
    await db.insertSignal(signalRow(station, s, 'OPENING', null));
    const issue = await jira.createIssue({
      projectKey: cfg.projectKey,
      issueTypeId: cfg.issueTypeId,
      summary: capaSummary(c),
      description: capaDescription(c),
      property: capaProperty(c),
    });
    await db.insertCapa(capaRecord(issue.key, station, s));
    await db.updateSignal(s.id, { status: 'CAPA', capaKey: issue.key });
    for (const m of members.slice(1)) await db.insertSignal(signalRow(station, m, 'ATTACHED', issue.key));
    stationCapas.push({ ...capaRecord(issue.key, station, s) });
    summary.created.push({ key: issue.key, station: station.code, shift: s.shift, defectCode: s.defectCode, week: s.weekStart });
  }

  // Signals for CAPAs that were already open: one comment per CAPA with the new numbers.
  const byCapa = new Map();
  for (const a of actions.filter((x) => x.type === 'attach' && x.capaKey)) {
    if (!byCapa.has(a.capaKey)) byCapa.set(a.capaKey, []);
    byCapa.get(a.capaKey).push(a.signal);
  }
  for (const [key, sigs] of byCapa) {
    const capa = stationCapas.find((c) => c.issueKey === key);
    // The spike window grows by the new weeks of the CAPA's own shift (its defect code's counts).
    let spike = null;
    const rowsOfCode = codeRows(capa.shift, capa.defectCode);
    // Only a CAPA still before its first fix: after it, new weeks belong to verification, not the spike.
    const beforeFix = !capa.effectiveDate && !(Number(capa.reopenCount ?? 0) > 0);
    const newWeeks = !beforeFix ? [] : [...new Set(sigs.filter((s) => s.shift === capa.shift).map((s) => s.weekStart))]
      .filter((w) => !capa.spikeEnd || w > capa.spikeEnd).sort();
    if (newWeeks.length) {
      let spikeN = capa.spikeN ?? 0;
      let spikeX = capa.spikeX ?? 0;
      for (const w of newWeeks) {
        const r = rowsOfCode.find((x) => x.weekStart === w);
        if (r) {
          spikeN += r.parts;
          spikeX += r.defects;
        }
      }
      spike = { spikeStart: capa.spikeStart, spikeEnd: newWeeks[newWeeks.length - 1], spikeN, spikeX, ps: spikeN ? spikeX / spikeN : null };
    }
    const ok = await jira.addComment(key, attachComment(capa, sigs, spike));
    if (!ok) {
      // Deleted in Jira since the check: drop it and evaluate these weeks again next run.
      await db.setCapaStage(key, STAGE.DELETED);
      throw new Error(`CAPA ${key} was deleted in Jira; its signals will be evaluated again`);
    }
    for (const s of sigs) await db.insertSignal(signalRow(station, s, 'ATTACHED', key));
    if (spike) {
      await db.updateCapaSpike(key, spike);
      Object.assign(capa, spike);
    }
    summary.attached.push({ key, signals: sigs.length, weeks: [...new Set(sigs.map((s) => s.weekStart))] });
  }

  for (const a of actions.filter((x) => x.type === 'review')) {
    await db.insertSignal(signalRow(station, a.signal, 'REVIEW', null));
    summary.review.push({ station: station.code, shift: a.signal.shift, defectCode: a.signal.defectCode, week: a.signal.weekStart });
  }

  for (const a of actions.filter((x) => x.type === 'watch')) {
    await db.insertSignal(signalRow(station, a.signal, 'WATCH', null));
    summary.watch.push({ station: station.code, shift: a.signal.shift, series: a.signal.seriesCode, defectCode: a.signal.defectCode, week: a.signal.weekStart });
  }

  await db.setScannedThrough(station.id, result.latestWeek);
  const from = result.reportFrom;
  return new Set(rows.filter((r) => r.week >= from && r.week <= result.latestWeek && r.parts > 0).map((r) => r.week)).size;
}

/** One phrase for Past imports: what the import's detection run found. */
export function foundText(summary) {
  const n = summary.created.length;
  const attached = summary.attached.length;
  const watch = summary.watch.length;
  const out = [];
  if (n) out.push(`${n} new problem${n === 1 ? '' : 's'}`);
  if (attached) out.push(`${attached === 1 ? 'a known problem' : `${attached} known problems`} again`);
  if (watch) out.push(`${watch} to watch`);
  const review = summary.review?.length ?? 0;
  if (review) out.push(`${review} for review`);
  const noted = summary.correctedClosed?.length ?? 0;
  if (noted) out.push(`past weeks corrected: noted on closed ${summary.correctedClosed.join(', ')}`);
  else if (summary.rechecked?.length) out.push('past weeks checked again');
  if (summary.errors.length) out.push('some stations not checked yet');
  return out.length ? out.join(', ') : 'Nothing unusual';
}

/** Queue job. reason: 'import' | 'button'. */
export async function detectJob({ reason = 'button', importId = null, retryCount = 0 } = {}, deps = defaultDeps()) {
  const { db } = deps;
  const summary = {
    at: deps.now(), reason, importId, status: 'DONE', stations: 0, weeksEvaluated: 0,
    created: [], attached: [], watch: [], review: [], recovered: [], errors: [], message: '',
  };
  const cfg = await deps.loadConfig();
  cfg.simulated = deps.simDate ? Boolean(await deps.simDate()) : false;
  summary.simulated = cfg.simulated;
  if (!cfg.projectKey || !cfg.issueTypeId) {
    summary.status = 'NEEDS_SETUP';
    summary.message = 'Detection needs the CAPA project and issue type: run Setup (Setup tab) first. No weeks were evaluated, so nothing is missed.';
    await deps.saveRun(summary);
    if (importId && db.setImportFound) await db.setImportFound(importId, 'Not checked yet: run Setup first').catch(() => null);
    console.log(`[detect] ${summary.message}`);
    return summary;
  }

  await recoverOpeners(cfg, deps, summary);

  // Only weeks up to the working date (the simulated date while the time slider has set one).
  const asOf = deps.asOf ? await deps.asOf() : new Date().toISOString().slice(0, 10);
  summary.asOf = asOf;
  const latest = await db.latestWeek(asOf);
  const stations = (await db.loadStations()).sort((a, b) => (a.code < b.code ? -1 : 1));
  if (!latest || !stations.length) {
    summary.message = 'No line data yet.';
    await deps.saveRun(summary);
    if (importId && db.setImportFound) await db.setImportFound(importId, foundText(summary)).catch(() => null);
    return summary;
  }
  // Weeks this import corrected that were already checked: checked again (from that week on).
  const corrections = importId && db.correctionsOfBatch ? await db.correctionsOfBatch(importId) : [];
  const byCode = new Map(stations.map((s) => [s.code, s]));
  for (const c of corrections) {
    const st = byCode.get(c.station);
    if (!st?.scannedThrough || c.week > st.scannedThrough) continue;
    const back = addDays(c.week, -7);
    if (back < st.scannedThrough) {
      await db.rewindScannedThrough(st.id, back);
      st.scannedThrough = back;
    }
  }
  summary.rechecked = [...new Set(corrections.filter((c) => byCode.has(c.station)).map((c) => c.station))];

  const from = addDays(latest, -HISTORY_DAYS);
  const ids = stations.map((s) => s.id);
  const production = await db.loadProduction(ids, from, asOf);
  const defects = await db.loadDefects(ids, from, asOf);
  const capas = await db.loadCapas();
  const group = (list) => {
    const m = new Map();
    for (const x of list) {
      if (!m.has(x.stationId)) m.set(x.stationId, []);
      m.get(x.stationId).push(x);
    }
    return m;
  };
  const prodBy = group(production);
  const defBy = group(defects);
  const capaBy = group(capas);

  for (const station of stations) {
    const rows = prodBy.get(station.id);
    if (!rows?.length) continue;
    try {
      const weeks = await detectOne(station, rows, defBy.get(station.id) ?? [], capaBy.get(station.id) ?? [], cfg, deps, summary);
      if (weeks) {
        summary.stations += 1;
        summary.weeksEvaluated += weeks;
      }
    } catch (e) {
      const detail = e?.context?.debug?.message;
      console.error(`[detect] ${station.code}: ${e?.message ?? e}${detail ? ` (${detail})` : ''}`);
      summary.errors.push(`${station.code}: ${userMessage(e, `checking ${station.code}`)}`);
    }
  }

  const parts = [
    `${summary.stations} station${summary.stations === 1 ? '' : 's'} with new weeks`,
    `${summary.created.length} CAPA${summary.created.length === 1 ? '' : 's'} opened`,
    `${summary.attached.reduce((n, a) => n + a.signals, 0)} signal(s) attached to open CAPAs`,
    `${summary.watch.length} WATCH`,
    ...(summary.review.length ? [`${summary.review.length} for review (simulated date: no new CAPA)`] : []),
  ];
  summary.message = `${parts.join(', ')}.`;
  if (summary.errors.length) {
    summary.status = retryCount < MAX_RETRIES ? 'RETRYING' : 'ERRORS';
    summary.message += ` ${summary.errors.length} station(s) failed and ${summary.status === 'RETRYING' ? 'will be retried' : 'will be evaluated again on the next run'}.`;
  }
  if (summary.status !== 'RETRYING' && corrections.length) {
    summary.correctedClosed = await noteClosedCorrections(corrections, byCode, capas, asOf, deps);
  }
  await deps.saveRun(summary);
  if (importId && summary.status !== 'RETRYING' && db.setImportFound) {
    try {
      await db.setImportFound(importId, foundText(summary));
    } catch (e) {
      console.error(`[detect] could not record what import ${importId} found: ${e.message}`);
    }
  }
  // Earlier imports still waiting for a result were read by this run (all weeks up to the working date).
  if (summary.status !== 'RETRYING' && db.markPendingImportsChecked) {
    try {
      await db.markPendingImportsChecked(summary.at);
    } catch (e) {
      console.error(`[detect] could not mark earlier imports checked: ${e.message}`);
    }
  }
  console.log(`[detect] ${reason}${importId ? ` after import ${importId}` : ''}: ${summary.message}`
    + (summary.created.length ? ` Opened ${summary.created.map((c) => c.key).join(', ')}.` : ''));
  if (summary.status === 'RETRYING') throw new Error(`detection: ${summary.errors.join('; ')}`);
  return summary;
}
