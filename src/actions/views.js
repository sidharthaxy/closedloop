// What the agent's actions return (M5). Pure: the action handlers pass in database rows, so every
// number and sentence here is unit-tested. Compact JSON: numbers with units, ids, and which data
// each number came from (evidence ids, src/engine/evidence.js). Never operator names: operators
// appear only as counts.

import { ML_TRAINED_ON, mlRankingNote, scoresLabel } from '../lib/mlCredit.js';
import { defectLabel, headline, isoWeek, stationLabel, verdictBadge, verdictSentence } from '../lib/present.js';
import { evidenceId } from '../engine/evidence.js';
import { isHumanCategory } from '../engine/rootCause.js';
import { RULE_TEXT } from '../jira/capaText.js';
import { capaStatus } from '../lib/capaStatus.js';

export const UNIT = 'bad parts per 100 parts made';
const DAY_MS = 86_400_000;
export const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY_MS).toISOString().slice(0, 10);

/** Defects per 100 parts made, 2 decimals (null without parts). */
export const per100 = (x, n) => (n > 0 ? Math.round((10000 * x) / n) / 100 : null);
const round2 = (v) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 100) / 100);
const times = (rate, normal) => (rate !== null && normal ? round2(rate / normal) : null);

/** "L2", "Line 2", "line l2", "2" -> "L2"; null if not a line. */
export function lineCode(input) {
  const m = /^\s*(?:line\s*)?l?\s*([a-z0-9]+)\s*$/i.exec(String(input ?? ''));
  return m ? `L${m[1].toUpperCase()}` : null;
}

/** A yes/no input from the model: true, "true", "yes", 1. */
export const truthy = (v) => v === true || v === 1 || /^(true|yes|y|1)$/i.test(String(v ?? '').trim());

/** A CAPA key from the input, else from the issue the user is viewing (payload context). */
export function capaKeyFrom(payload) {
  const input = String(payload?.capaKey ?? '').trim().toUpperCase();
  if (/^[A-Z][A-Z0-9_]+-\d+$/.test(input)) return input;
  const ctx = payload?.context?.jira?.issueKey;
  return typeof ctx === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(ctx) ? ctx : null;
}

const LIVE = (c) => c.stage !== 'UNDONE' && c.stage !== 'DELETED';
const STAGE_WORDS = {
  DETECTED: 'detected, no cause yet', INVESTIGATING: 'investigating the cause', FIXING: 'SOP change drafted or approved',
  PROVING: 'fix live, being checked at day 30, 60, 90', CLOSED: 'closed', MANAGER: 'needs a manager',
};

// ---------- rank-stations ----------

/**
 * @param stations [{ id, code }] of the line
 * @param now      productionTotals rows for the window; prev: the 8 weeks before it
 * @param defects  defectTotals rows for the window
 * @param ml       mlScores rows
 */
export const MIN_EXPECTED = 5;

export function rankStations({ line, from, to, stations, now, prev, defects, ml, mlSource = { source: 'DEMO', version: null }, asOf, includeLowVolume = false, minExpected = MIN_EXPECTED }) {
  const byStation = (rows, id) => rows.filter((r) => r.stationId === id);
  const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
  const rows = [];
  const noOutput = [];
  // The normal rate a station is held to: its own previous 8 weeks, else the line's, else the line's
  // rate in the window. Expected bad parts = parts made x that rate (the same test detection uses
  // for WATCH): below minExpected the station made too few parts to say anything.
  const lineRate = (rs) => (sum(rs, 'parts') ? sum(rs, 'defects') / sum(rs, 'parts') : null);
  const lineNormal = lineRate(prev) ?? lineRate(now);
  for (const s of stations) {
    const mine = byStation(now, s.id);
    const parts = sum(mine, 'parts');
    if (!parts) { noOutput.push(s.code); continue; }
    const bad = sum(mine, 'defects');
    const before = byStation(prev, s.id);
    const prevRate = per100(sum(before, 'defects'), sum(before, 'parts'));
    const codes = new Map();
    for (const d of byStation(defects, s.id)) codes.set(d.code, (codes.get(d.code) ?? 0) + d.defects);
    const top = [...codes.entries()].sort((a, b) => b[1] - a[1])[0];
    const rate = per100(bad, parts);
    const prevParts = sum(before, 'parts');
    const normalRate = prevParts ? sum(before, 'defects') / prevParts : lineNormal;
    const expected = normalRate === null ? null : round2(parts * normalRate);
    rows.push({
      station: s.code,
      where: stationLabel(s.code),
      parts,
      badParts: bad,
      per100: rate,
      previous8WeeksPer100: prevRate,
      timesPrevious: times(rate, prevRate),
      byShift: mine.sort((a, b) => (a.shift < b.shift ? -1 : 1)).map((r) => ({ shift: r.shift, parts: r.parts, badParts: r.defects, per100: per100(r.defects, r.parts) })),
      topDefect: top ? { code: top[0], label: defectLabel(top[0]), badParts: top[1], shareOfBadParts: bad ? round2(top[1] / bad) : null } : null,
      expectedBadPartsAtNormalRate: expected,
      lowVolume: expected !== null && expected < minExpected,
      evidenceId: evidenceId.stationRate(s.code, from, to),
    });
  }
  const low = rows.filter((r) => r.lowVolume);
  const lowVolume = {
    count: low.length,
    stations: includeLowVolume ? low.map((r) => ({ station: r.station, where: r.where, parts: r.parts, badParts: r.badParts, per100: r.per100, expectedBadPartsAtNormalRate: r.expectedBadPartsAtNormalRate })) : low.map((r) => r.station),
    note: `Stations that made too few parts to judge: fewer than ${minExpected} bad parts expected at their normal rate, so a high rate there can be chance. They are WATCH, not CAPA material, and are ${includeLowVolume ? 'listed here' : 'left out of the ranking (ask with includeLowVolume to see their numbers)'}.`,
  };
  const keep = (r) => includeLowVolume || !r?.lowVolume;
  const scored = ml.filter((m) => stations.some((s) => s.id === m.stationId));
  const base = {
    line, window: { from, to, note: 'Weeks starting in this range, up to the working date; weeks with no parts made are skipped.' }, asOf, unit: UNIT,
  };
  if (scored.length) {
    const model = scored[0];
    const shap = new Map(scored.map((m) => [m.stationId, m]));
    const codeOf = new Map(stations.map((s) => [s.id, s.code]));
    const ranked = [...scored].sort((a, b) => b.shapShare - a.shapShare)
      .map((m) => ({ m, r: rows.find((x) => x.station === codeOf.get(m.stationId)) ?? null }))
      .filter(({ r }) => keep(r))
      .map(({ m, r }, i) => ({
        rank: i + 1, station: codeOf.get(m.stationId), where: stationLabel(codeOf.get(m.stationId)), shapShare: round2(m.shapShare), shapSharePercent: round2(m.shapShare * 100), failureRate: r, evidenceId: evidenceId.ml(codeOf.get(m.stationId)),
      }));
    return {
      ...base,
      method: 'ML_SHAP',
      methodNote: mlRankingNote(round2(model.modelMcc), mlSource),
      model: {
        kind: 'LightGBM with SHAP', trainedOn: ML_TRAINED_ON, scores: scoresLabel(mlSource), version: mlSource.version ?? null, source: mlSource.source,
        mcc: round2(model.modelMcc), rowsScored: model.rowsScored, trainedFrom: model.trainedFrom, trainedTo: model.trainedTo,
      },
      ranked,
      notScoredByMl: rows.filter((r) => keep(r) && !stations.some((s) => s.code === r.station && shap.has(s.id))).map((r) => r.station),
      lowVolume,
      noOutput,
      source: [mlSource.source === 'UPLOADED' ? 'ml_score_versions' : 'ml_station_scores', 'production_weekly', 'defects_weekly'],
    };
  }
  return {
    ...base,
    method: 'FAILURE_RATE',
    methodNote: `No ML scores are loaded for line ${line}, so stations are ranked by plain failure rate (${UNIT}).`,
    ranked: rows.filter(keep).sort((a, b) => b.per100 - a.per100).slice(0, 15).map((r, i) => ({ rank: i + 1, ...r })),
    lowVolume,
    noOutput,
    source: ['production_weekly', 'defects_weekly'],
  };
}

// ---------- get-open-signals ----------

/** Open signals: WATCH, or CAPA/ATTACHED whose CAPA is still open. Newest first, one per series-week. */
export function openSignals({ signals, capas, line, asOf, includeWatch = false, jiraStatus = {} }) {
  const capaOf = new Map(capas.map((c) => [c.issueKey, c]));
  const statusOf = (key) => (capaOf.get(key) ? capaStatus(capaOf.get(key), [], jiraStatus[key] ?? null) : null);
  const closed = (key) => {
    const c = capaOf.get(key);
    return !c || ['CLOSED', 'UNDONE', 'DELETED'].includes(c.stage) || c.outcome === 'FIXED';
  };
  const seen = new Set();
  const out = [];
  const watched = new Set();
  for (const s of signals) {
    if (line && !(s.stationCode ?? '').startsWith(`${line}_`)) continue;
    if (s.status !== 'WATCH' && closed(s.capaKey)) continue;
    const k = `${s.stationId}|${s.shift}|${s.seriesCode}|${s.weekStart}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (s.status === 'WATCH' && !includeWatch) { watched.add(s.stationCode); continue; }
    const code = s.seriesCode === '*' ? 'all defects' : s.defectCode;
    out.push({
      evidenceId: evidenceId.signal(s.id),
      station: s.stationCode,
      where: stationLabel(s.stationCode),
      shift: s.shift,
      defect: s.seriesCode === '*' ? 'All defects' : defectLabel(s.defectCode),
      defectCode: s.seriesCode === '*' ? null : s.defectCode,
      week: s.weekStart,
      isoWeek: isoWeek(s.weekStart),
      per100: round2(s.rate * 100),
      normalPer100: round2(s.baselineRate * 100),
      timesNormal: times(s.rate, s.baselineRate),
      parts: s.parts,
      badParts: s.defects,
      rules: s.rules.map((r) => RULE_TEXT[r] ?? r),
      status: s.status,
      meaning: s.status === 'WATCH'
        ? 'Watching: too few parts for a CAPA (fewer than 5 bad parts expected at the normal rate).'
        : s.status === 'REVIEW'
          ? 'For review: found while the time slider set a simulated date, so no CAPA was opened for it.'
          : `CAPA ${s.capaKey}: ${statusOf(s.capaKey)?.text ?? 'status unknown.'}`,
      capaKey: s.status === 'WATCH' || s.status === 'REVIEW' ? null : s.capaKey,
      capaStatus: s.status === 'WATCH' || s.status === 'REVIEW' ? null : statusOf(s.capaKey),
      series: code,
    });
  }
  return {
    line: line ?? 'all lines', asOf, unit: UNIT, count: out.length, signals: out.slice(0, 25),
    watchOnly: includeWatch ? null : {
      stations: [...watched].sort(),
      note: 'Signals on stations with too few parts for a CAPA (fewer than 5 bad parts expected) are WATCH and left out; ask with includeWatch to see them.',
    },
    note: out.length ? null : (includeWatch ? 'No open signals in the last 8 weeks.' : 'No open CAPA signals in the last 8 weeks.'),
    source: ['signals', 'capas'],
  };
}

// ---------- get-capa-evidence ----------

/** The SOP version in force at asOf: latest approved change published by then, else the highest trained version. */
export function versionInForce({ approved = [], training = [], asOf }) {
  const pub = approved.filter((c) => c.newVersion && c.publishedOn && c.publishedOn <= asOf).map((c) => c.newVersion);
  const trained = training.filter((t) => t.completedOn && t.completedOn <= asOf).map((t) => t.version);
  const a = pub.length ? Math.max(...pub) : null;
  const t = trained.length ? Math.max(...trained) : null;
  if (a !== null && (t === null || a >= t)) return { version: a, source: 'the latest approved SOP change published by the working date' };
  if (t !== null) return { version: t, source: 'the highest version in the training records (no approved ClosedLoop change yet)' };
  return { version: null, source: 'unknown: no approved change and no training records for this SOP' };
}

/**
 * Training coverage per shift for one SOP version. Unknown is not zero: an operator with no record of
 * this SOP at all is "unknown", one with only older versions is "not trained".
 */
export function coverage({ roster, training, version, capaKey }) {
  const best = new Map();
  for (const t of training) best.set(t.operatorId, Math.max(best.get(t.operatorId) ?? 0, t.version));
  return [...roster.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([shift, ops]) => {
    const trained = version === null ? 0 : ops.filter((o) => (best.get(o) ?? 0) >= version).length;
    const unknown = ops.filter((o) => !best.has(o)).length;
    return {
      shift,
      activeOperators: ops.length,
      trained,
      notTrained: ops.length - trained - unknown,
      unknown,
      percentTrained: ops.length && version !== null ? Math.round((100 * trained) / ops.length) : null,
      evidenceId: evidenceId.training(capaKey, shift),
    };
  });
}

/** Rate by shift in a window, for the CAPA's defect code (or all defects). */
export function shiftRates({ production, defects, code, stationId }) {
  const shifts = [...new Set(production.filter((p) => p.stationId === stationId).map((p) => p.shift))].sort();
  return shifts.map((shift) => {
    const p = production.find((x) => x.stationId === stationId && x.shift === shift);
    const x = code ? defects.filter((d) => d.stationId === stationId && d.shift === shift && d.code === code).reduce((s, d) => s + d.defects, 0) : p.defects;
    return { shift, parts: p.parts, badParts: x, per100: per100(x, p.parts) };
  });
}

export function capaEvidence({
  capa, sopChanges, verdicts, proposals, sop, trainingCoverage, spikeShifts, baselineShifts, pastCapas, asOf, simDate, jiraStatus = {},
}) {
  const status = capaStatus(capa, sopChanges, jiraStatus[capa.issueKey] ?? null);
  const code = capa.defectCode ?? 'QC_FAIL';
  const normal = capa.n0 ? per100(capa.x0, capa.n0) : null;
  const spike = capa.spikeN ? per100(capa.spikeX, capa.spikeN) : (capa.ps !== null ? round2(capa.ps * 100) : null);
  const clock = verdicts.filter((v) => capa.effectiveDate && v.effectiveDate === capa.effectiveDate);
  const last = clock[clock.length - 1] ?? verdicts[verdicts.length - 1] ?? null;
  const usedBasis = last?.details?.basis ?? null;
  const perCode = code !== 'QC_FAIL' && usedBasis !== 'total';
  const h = headline(capa);
  return {
    capaKey: capa.issueKey,
    headline: h.title,
    station: capa.stationCode,
    where: stationLabel(capa.stationCode),
    shift: capa.shift,
    defectCode: code,
    defect: defectLabel(code),
    status,
    stage: { id: status.stage, meaning: STAGE_WORDS[status.stage] },
    reopenCount: capa.reopenCount ?? 0,
    verdictBasis: perCode
      ? { basis: 'PER_CODE', text: `Verdicts count only ${code} defects (x) against parts made (n) at ${capa.stationCode} shift ${capa.shift}.` }
      : { basis: 'TOTAL', text: code === 'QC_FAIL'
        ? 'This station has no breakdown by defect code, so verdicts count all defects against parts made.'
        : `A post-fix week had no breakdown by defect code, so verdicts count all defects (weeks ${(last?.details?.missingWeeks ?? []).join(', ') || 'unknown'}).` },
    unit: UNIT,
    rates: {
      normal: normal === null ? null : {
        per100: normal, badParts: capa.x0, parts: capa.n0, weeks: { from: capa.baselineStart, to: capa.baselineEnd },
        note: '8 weeks before the spike, zero-output weeks and other CAPAs\' windows skipped', evidenceId: evidenceId.capa(capa.issueKey, 'baseline'),
      },
      spike: spike === null ? null : {
        per100: spike, badParts: capa.spikeX, parts: capa.spikeN, weeks: { from: capa.spikeStart, to: capa.spikeEnd ?? capa.spikeStart },
        timesNormal: times(spike, normal), evidenceId: evidenceId.capa(capa.issueKey, 'spike'),
      },
      afterFix: last ? {
        per100: last.p1 === null ? null : round2(last.p1 * 100), badParts: last.x1, parts: last.n1, checkpointDay: last.checkpoint,
        asOf: last.asOf, verdict: last.verdict, simulated: last.simulated, evidenceId: evidenceId.verdict(last.id),
      } : { per100: null, note: capa.effectiveDate ? 'No checkpoint yet: the first check is at day 30.' : 'No fix is live yet, so there is no after-fix rate.' },
    },
    byShiftDuringSpike: spikeShifts.length ? { weeks: { from: capa.spikeStart, to: capa.spikeEnd ?? capa.spikeStart }, shifts: spikeShifts, evidenceId: evidenceId.shifts(capa.issueKey) } : null,
    byShiftDuringNormal: baselineShifts.length ? { weeks: { from: capa.baselineStart, to: capa.baselineEnd }, shifts: baselineShifts } : null,
    sop: {
      code: sop.code, codeSource: sop.codeSource, versionInForce: sop.version, versionSource: sop.versionSource,
      changes: sopChanges.map((c) => ({
        status: c.status, stepNo: c.stepNo, newVersion: c.newVersion, publishedOn: c.publishedOn,
        ...(c.status === 'REJECTED' ? { rejectReason: c.rejectReason ?? null, meaning: 'A person rejected this draft for the reason given: redraft with it in mind.' } : {}),
        ...(c.status === 'STALE' ? { meaning: 'The SOP page changed in Confluence after this was drafted, so it was not published: read the steps again and redraft.' } : {}),
        ...(c.status === 'APPROVED' ? { meaning: 'A person approved this change and it was published in Confluence.' } : {}),
      })),
    },
    trainingCoverage: {
      sop: sop.code && sop.version !== null ? `${sop.code} v${sop.version}` : sop.code,
      shifts: trainingCoverage,
      note: 'From the roster (active operators) and the training records. Unknown means no training record for this SOP at all, which is not the same as untrained.',
    },
    rootCause: {
      recorded: capa.rootCauseCategory ? { category: capa.rootCauseCategory, systemicCause: capa.systemicCause ?? null, blamesAPerson: isHumanCategory(capa.rootCauseCategory) } : null,
      proposals: proposals.map((p) => ({ id: p.id, round: p.round, category: p.category, systemicCause: p.systemicCause, evidenceId: evidenceId.proposal(p.id) })),
    },
    pastCapasOnStation: pastCapas.map((c) => ({
      capaKey: c.issueKey, defectCode: c.defectCode, shift: c.shift, status: capaStatus(c, [], jiraStatus[c.issueKey] ?? null),
      cause: c.rootCauseCategory ?? null, outcome: c.outcome ?? null, reopenCount: c.reopenCount ?? 0,
    })),
    asOf, simulatedDate: simDate ?? null,
    source: ['capas', 'production_weekly', 'defects_weekly', 'roster', 'sop_training', 'sop_changes', 'verdicts', 'root_cause_proposals'],
  };
}

// ---------- get-verdict ----------

export function verdictView({ capa, verdicts, cfg, asOf, simDate }) {
  const clock = verdicts.filter((v) => capa.effectiveDate && v.effectiveDate === capa.effectiveDate);
  const last = clock[clock.length - 1] ?? verdicts[verdicts.length - 1] ?? null;
  let next = null;
  if (capa.effectiveDate) {
    const done = new Set(clock.map((v) => v.checkpoint));
    const day = [30, 60, 90, 120].find((d) => !done.has(d));
    if (day && !['CLOSED', 'UNDONE', 'DELETED'].includes(capa.stage)) next = { day, date: addDays(capa.effectiveDate, day) };
  }
  const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
  return {
    capaKey: capa.issueKey,
    where: stationLabel(capa.stationCode),
    sentence: verdictSentence(capa, clock[clock.length - 1] ?? null),
    clock: capa.effectiveDate
      ? { effectiveDate: capa.effectiveDate, note: 'Day 0 is the later of the SOP version going live and 90% of the shift being trained.' }
      : { effectiveDate: null, notStartedBecause: capa.eReason ?? 'No approved SOP change with enough of the shift trained yet.' },
    latest: last ? {
      checkpointDay: last.checkpoint, asOf: last.asOf, verdict: last.verdict, verdictText: verdictBadge(last.verdict).text,
      n1: last.n1, x1: last.x1, p1Per100: last.p1 === null ? null : round2(last.p1 * 100), upper95Per100: last.upper95 === null ? null : round2(last.upper95 * 100),
      pValue: last.pValue, normalPer100: p0 === null ? null : round2(p0 * 100), simulated: last.simulated,
      ofAnEarlierClock: Boolean(capa.effectiveDate !== last.effectiveDate), evidenceId: evidenceId.verdict(last.id),
    } : null,
    nextCheck: next,
    rules: `NOT_ENOUGH_DATA if fewer than ${cfg.minExpected} bad parts expected; NOT_FIXED by a one-sided exact binomial test (alpha ${cfg.alphaEarly} before day 90, ${cfg.alpha} at day 90); INCONCLUSIVE if the 95% Wilson upper bound is above ${cfg.margin}× normal or the rate is at the spike level; else HOLDING before day 90 and FIXED at day 90.`,
    unit: UNIT,
    asOf,
    simulatedDate: simDate ?? null,
    source: ['verdicts', 'capas', 'settings'],
  };
}

// ---------- get-scorecard ----------

/** Share of CAPAs whose fix held, by root-cause category. */
export function scorecard({ capas, verdicts, proposalCats }) {
  const live = capas.filter(LIVE);
  const failed = new Set(verdicts.filter((v) => v.verdict === 'NOT_FIXED').map((v) => v.capaKey));
  const groups = new Map();
  for (const c of live) {
    const cat = c.rootCauseCategory ?? proposalCats.get(c.issueKey) ?? 'NOT_RECORDED';
    const held = c.outcome === 'FIXED' && !failed.has(c.issueKey);
    const cameBack = failed.has(c.issueKey);
    if (!groups.has(cat)) groups.set(cat, { category: cat, capas: 0, held: 0, cameBack: 0, stillOpen: 0, keysCameBack: [] });
    const g = groups.get(cat);
    g.capas += 1;
    if (held) g.held += 1;
    else if (cameBack) { g.cameBack += 1; g.keysCameBack.push(c.issueKey); } else g.stillOpen += 1;
  }
  const rows = [...groups.values()].map((g) => ({
    ...g,
    shareHeld: g.held + g.cameBack ? round2(g.held / (g.held + g.cameBack)) : null,
    categorySource: g.category === 'NOT_RECORDED' ? 'no cause recorded or proposed' : null,
  })).sort((a, b) => b.capas - a.capas);
  const held = rows.reduce((s, r) => s + r.held, 0);
  const back = rows.reduce((s, r) => s + r.cameBack, 0);
  return {
    total: { capas: live.length, provenFixed: held, cameBack: back, shareHeld: held + back ? round2(held / (held + back)) : null },
    byCategory: rows,
    note: 'Held: closed by a FIXED verdict at day 90 and never NOT_FIXED. Came back: a NOT_FIXED verdict at any check. The category is the cause recorded on the CAPA, else the agent\'s latest proposal.',
    source: ['capas', 'verdicts', 'root_cause_proposals'],
  };
}
