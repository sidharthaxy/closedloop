// Verification (M7, guide part 4). runVerification(asOf) is the one entry point: the daily trigger
// calls it with the working date (settings.simDate if the time slider set one, otherwise today) and
// the Demo tab's slider calls it with the date it sets. It lists the CAPAs still being verified and
// queues them in batches; each batch job (verifyBatchJob) works one CAPA at a time:
//
//   1. effective date E (effectiveDateFor) from the latest approved SOP change and the roster's
//      training, as of asOf. Unknown: E stays empty, the reason is stored on the CAPA and posted once.
//   2. every checkpoint (day 30, 60, 90, 120 after E) on or before asOf that has no verdict yet, in
//      order, each with only the weeks from E to its own date: verdict row, Jira comment with the
//      numbers, then the stage: FIXED closes (Done), NOT_FIXED reopens (Investigate), a second reopen
//      or no verdict by day 120 escalates.
//
// Every weekly read stops at asOf, so future-dated rows stay hidden until the slider reaches them.
// Verdicts and comments made on a simulated date (asOf after today) are marked simulated.
// A verdict row is keyed by CAPA, E and checkpoint, so a repeated run never evaluates one twice.

import { userMessage } from '../lib/plainError.js';
import { randomUUID } from 'node:crypto';
import * as sqlDb from '../db/verificationQueries.js';
import { getSetting, setSetting } from '../db/queries.js';
import { buildSeries, TOTAL, UNCODED } from '../engine/detection.js';
import { DEFAULT_CFG, VERDICTS } from '../engine/verdicts.js';
import {
  addDays, checkpointsDue, decide, effectiveDateFor, evaluateCheckpoint, STAGES, VERIFIABLE,
} from '../engine/verification.js';
import { capaJiraClient } from '../jira/capa.js';
import {
  clockStartedComment, clockWaitingComment, verdictComment, VERDICT_TEXT,
} from '../jira/capaText.js';
import { todayUtc } from '../lib/asOf.js';
import { stationLabel } from '../lib/present.js';

export const BATCH_SIZE = 5;
export const RUN_KEY = 'verification.run';
const HISTORY_DAYS = 728;

export const defaultDeps = () => ({
  db: sqlDb,
  jira: capaJiraClient,
  getSetting,
  saveRun: (run) => setSetting(RUN_KEY, JSON.stringify(run)),
  loadRun: async () => {
    try { return JSON.parse((await getSetting(RUN_KEY)) ?? 'null'); } catch (e) { return null; }
  },
  enqueue: async (type, data) => (await import('./jobRunner.js')).enqueueJob(type, data),
  recordClosure: async (capa, info) => (await import('../capa/auditPack.js')).recordFixedClosure(capa, info),
  flagUnproven: async (asOf) => (await import('./unproven.js')).flagUnprovenClosures(asOf),
  today: todayUtc,
  now: () => new Date().toISOString(),
});

export async function loadVerdictCfg(get = getSetting) {
  const n = async (k) => {
    const v = Number(await get(k));
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_CFG[k];
  };
  return { minExpected: await n('minExpected'), margin: await n('margin'), alpha: await n('alpha'), alphaEarly: await n('alphaEarly') };
}

/** The verdict stands either way; a status Jira would not move is logged, not silent. */
function warnIfStuck(issueKey, to, result) {
  if (result === 'no-transition') console.warn(`[verify] ${issueKey}: Jira status couldn't be moved to ${to}: the workflow has no transition there. Check Setup.`);
}

/** After a run: the "closed without proof" check (M9). Never fails the run. */
async function flagAfterRun(asOf, deps) {
  if (!deps.flagUnproven) return [];
  try { return await deps.flagUnproven(asOf); } catch (e) {
    console.error(`[verify] closed-without-proof check: ${e.message}`);
    return [];
  }
}

/** Lists the CAPAs to verify and queues them in batches. Returns the run record. */
export async function runVerification(asOf, { reason = 'button' } = {}, deps = defaultDeps()) {
  const capas = (await deps.db.loadCapas()).filter((c) => VERIFIABLE.has(c.stage))
    .sort((a, b) => (a.issueKey < b.issueKey ? -1 : 1));
  const keys = capas.map((c) => c.issueKey);
  const batches = [];
  for (let i = 0; i < keys.length; i += BATCH_SIZE) batches.push(keys.slice(i, i + BATCH_SIZE));
  const run = {
    runId: randomUUID(), asOf, reason, simulated: asOf > deps.today(), startedAt: deps.now(), finishedAt: null,
    status: batches.length ? 'RUNNING' : 'DONE', capas: keys.length, batches: batches.length, batchesDone: 0,
    verdicts: [], errors: [], message: batches.length ? '' : 'No CAPA is being verified.',
  };
  if (!batches.length) run.unproven = await flagAfterRun(asOf, deps);
  await deps.saveRun(run);
  for (const [i, batch] of batches.entries()) {
    await deps.enqueue('verifyBatch', { runId: run.runId, asOf, keys: batch, index: i });
  }
  console.log(`[verify] run ${run.runId} as of ${asOf} (${reason}): ${keys.length} CAPAs in ${batches.length} batches`);
  return run;
}

/** Queue job: one batch of CAPAs. */
export async function verifyBatchJob({ runId, asOf, keys = [] }, deps = defaultDeps()) {
  const run = await deps.loadRun();
  if (!run || run.runId !== runId) {
    console.log(`[verify] batch of run ${runId} skipped: a newer run replaced it`);
    return null;
  }
  const ctx = await loadContext(asOf, deps);
  for (const key of keys) {
    try {
      const capa = ctx.capas.find((c) => c.issueKey === key);
      if (!capa || !VERIFIABLE.has(capa.stage)) continue;
      const out = await verifyCapa(capa, ctx, deps);
      run.verdicts.push(...out);
    } catch (e) {
      console.error(`[verify] ${key}: ${e.message}`);
      run.errors.push({ key, message: userMessage(e, `checking ${key}`) });
    }
  }
  run.batchesDone += 1;
  if (run.batchesDone >= run.batches) {
    run.status = run.errors.length ? 'ERRORS' : 'DONE';
    run.finishedAt = deps.now();
    const counts = run.verdicts.reduce((m, v) => ({ ...m, [v.verdict]: (m[v.verdict] ?? 0) + 1 }), {});
    run.message = run.verdicts.length
      ? `${run.verdicts.length} checkpoint verdict(s): ${Object.entries(counts).map(([k, n]) => `${n} ${VERDICT_TEXT[k] ?? k}`).join(', ')}.`
      : 'No checkpoint was due.';
    run.unproven = await flagAfterRun(asOf, deps);
  }
  await deps.saveRun(run);
  return run;
}

async function loadContext(asOf, deps) {
  const { db } = deps;
  const [stations, capas, sopChanges, cfg] = await Promise.all([
    db.loadStations(), db.loadCapas(), db.approvedSopChanges(), loadVerdictCfg(deps.getSetting),
  ]);
  return { asOf, today: deps.today(), stations, capas, sopChanges, cfg };
}

/** The SOP change that starts the clock: the latest published by asOf, else the next one. */
function pickSopChange(capa, ctx) {
  const mine = ctx.sopChanges.filter((c) => c.capaKey === capa.issueKey && c.sopCode && c.newVersion)
    .filter((c) => !capa.lastReopenOn || c.publishedOn > capa.lastReopenOn)
    .sort((a, b) => (a.publishedOn < b.publishedOn ? -1 : 1));
  const published = mine.filter((c) => c.publishedOn <= ctx.asOf);
  return published[published.length - 1] ?? mine[0] ?? null;
}

/** The station after this one on the same line (by station code), or null. */
function nextStation(station, stations) {
  const line = stations.filter((s) => s.lineId === station.lineId).sort((a, b) => (a.code < b.code ? -1 : 1));
  const i = line.findIndex((s) => s.id === station.id);
  return i >= 0 ? line[i + 1] ?? null : null;
}

const undated = (s) => (s ?? '').replace(/\d{4}-\d{2}-\d{2}/g, '');
const reopenReason = (on) => `Reopened on ${on} after a Not fixed verdict: waiting for a new approved SOP change.`;

const seriesFor = (series, shift, code) => series.find((s) => s.shift === shift && s.code === code)?.rows ?? [];

async function verifyCapa(capa, ctx, { db, jira, recordClosure }) {
  const { asOf } = ctx;
  const simulated = asOf > ctx.today ? asOf : null;
  const station = ctx.stations.find((s) => s.id === capa.stationId);
  const stationCode = capa.stationCode ?? station?.code ?? capa.stationId;
  const change = pickSopChange(capa, ctx);

  // 1. Effective date.
  let e;
  if (!change && capa.lastReopenOn) {
    e = { date: null, reason: reopenReason(capa.lastReopenOn) };
  } else {
    const [active, training] = await Promise.all([
      db.activeOperators(capa.stationId, capa.shift),
      change ? db.trainingFor(change.sopCode, asOf) : [],
    ]);
    e = effectiveDateFor({ sopChange: change, activeOperators: active, training, stationCode, shift: capa.shift, asOf });
  }

  if (!e.date) {
    // The reason names the as-of date; it is posted again only when something else in it changes.
    const changed = undated(capa.eReason) !== undated(e.reason) || capa.effectiveDate;
    if (capa.eReason !== e.reason || capa.effectiveDate) await db.updateCapa(capa.issueKey, { effectiveDate: null, eReason: e.reason });
    if (changed) {
      await jira.addComment(capa.issueKey, clockWaitingComment({ reason: e.reason, simulated }));
      await jira.mergeProperty(capa.issueKey, { effectiveDate: null, eReason: e.reason });
    }
    return [];
  }

  const keepStage = capa.stage === STAGES.CLOSED_MANUAL;
  if (capa.effectiveDate !== e.date) {
    const stage = keepStage ? capa.stage : STAGES.VERIFY;
    await db.updateCapa(capa.issueKey, { effectiveDate: e.date, eReason: null, sopVersionAtE: change.newVersion, sopPageId: change.pageId ?? null, stage });
    await jira.addComment(capa.issueKey, clockStartedComment({ effective: e.date, summary: e.summary, simulated }));
    await jira.mergeProperty(capa.issueKey, { stage, effectiveDate: e.date, eReason: null, sopVersionAtE: change.newVersion });
    Object.assign(capa, { effectiveDate: e.date, eReason: null, stage });
  }

  // 2. Checkpoints due.
  const due = checkpointsDue(e.date, asOf, await db.doneCheckpoints(capa.issueKey, e.date));
  if (!due.length) return [];

  const next = station ? nextStation(station, ctx.stations) : null;
  const ids = [capa.stationId, ...(next ? [next.id] : [])];
  const from = [capa.baselineStart, capa.spikeStart, addDays(e.date, -HISTORY_DAYS)].filter(Boolean).sort()[0];
  const [production, defects] = await Promise.all([db.loadProduction(ids, from, asOf), db.loadDefects(ids, from, asOf)]);
  const own = buildSeries(production.filter((p) => p.stationId === capa.stationId), defects.filter((d) => d.stationId === capa.stationId));
  const code = capa.defectCode ?? UNCODED;
  const totalRows = seriesFor(own, capa.shift, TOTAL);
  const codeRows = seriesFor(own, capa.shift, code);
  // A QC_FAIL CAPA already counts everything not broken down, so a missing breakdown changes nothing.
  const breakdownWeeks = new Set(code === UNCODED
    ? totalRows.map((r) => r.weekStart)
    : defects.filter((d) => d.stationId === capa.stationId && d.shift === capa.shift).map((d) => d.week));

  const neighbours = own.filter((s) => s.code === code && s.shift !== capa.shift)
    .map((s) => ({ label: `${stationLabel(stationCode)}, shift ${s.shift}`, rows: s.rows }));
  if (next) {
    const theirs = buildSeries(production.filter((p) => p.stationId === next.id), defects.filter((d) => d.stationId === next.id));
    const rows = seriesFor(theirs, capa.shift, code);
    if (rows.length) neighbours.push({ label: `${next.code} shift ${capa.shift}`, rows });
  }
  const others = ctx.capas.filter((c) => c.stationId === capa.stationId && c.issueKey !== capa.issueKey).map((c) => ({
    issueKey: c.issueKey,
    effectiveDate: c.effectiveDate,
    sopPublishedOn: ctx.sopChanges.filter((s) => s.capaKey === c.issueKey).map((s) => s.publishedOn).sort().pop() ?? null,
  }));

  const out = [];
  for (const cp of due) {
    const ev = evaluateCheckpoint({ capa, effective: e.date, checkpoint: cp, codeRows, totalRows, breakdownWeeks, neighbours, others, cfg: ctx.cfg });
    const d = decide({ verdict: ev.result.verdict, checkpoint: cp, reopenCount: capa.reopenCount ?? 0 });
    const stage = d.action === 'NONE' && keepStage ? STAGES.CLOSED_MANUAL : d.stage;

    await jira.addComment(capa.issueKey, verdictComment({ capa: { ...capa, defectCode: code }, ev, d, simulated }));
    await db.insertVerdict({
      capaKey: capa.issueKey, checkpoint: cp, asOf: ev.to, effectiveDate: e.date, n1: ev.basis.n1, x1: ev.basis.x1,
      p1: ev.result.p1, upper95: ev.result.upper95, pValue: ev.result.pValue, verdict: ev.result.verdict, note: ev.result.reason,
      details: {
        basis: ev.basis.basis, missingWeeks: ev.basis.missingWeeks, n0: ev.basis.n0, x0: ev.basis.x0, ps: ev.basis.ps,
        window: { from: ev.from, to: ev.to, weeks: ev.basis.window.weeks }, alphaUsed: ev.result.alphaUsed,
        moved: ev.moved, joint: ev.joint, next: ev.next, action: d.action, stage, runAsOf: asOf,
      },
      simulated: Boolean(simulated),
      demo: Boolean(capa.demo),
    });

    const fields = { stage, reopenCount: d.reopenCount };
    if (d.action === 'CLOSE_FIXED') Object.assign(fields, { outcome: 'FIXED', closedOn: ev.to });
    else if (d.action === 'REOPEN') {
      // The reopen comment says why the clock stopped, so the next run has nothing new to post.
      Object.assign(fields, { lastReopenOn: ev.to, effectiveDate: null, eReason: reopenReason(ev.to), outcome: null, closedOn: null });
    } else if (d.action === 'ESCALATE') Object.assign(fields, { escalated: true, ...(d.reopened ? { lastReopenOn: ev.to } : {}) });
    await db.updateCapa(capa.issueKey, fields);
    // The property first: the close rule on the workflow (M9) reads lastVerdict when the CAPA moves to Done.
    await jira.mergeProperty(capa.issueKey, {
      stage, reopenCount: d.reopenCount, effectiveDate: fields.effectiveDate === null ? null : e.date,
      lastVerdict: { checkpoint: cp, verdict: ev.result.verdict, asOf: ev.to, simulated: Boolean(simulated) },
      ...(fields.escalated ? { escalated: true } : {}),
    });
    if (d.action === 'CLOSE_FIXED') {
      warnIfStuck(capa.issueKey, 'Done', await jira.transitionToCategory(capa.issueKey, 'done'));
      // The audit pack: recorded here, written as a user (src/capa/auditPack.js).
      if (recordClosure) await recordClosure({ ...capa, ...fields }, { decidedOn: ev.to, simulated: Boolean(simulated) });
    } else if (d.action === 'REOPEN' || d.action === 'ESCALATE') {
      warnIfStuck(capa.issueKey, 'In Progress', await jira.transitionToCategory(capa.issueKey, 'indeterminate', 'new'));
    }
    Object.assign(capa, fields);
    out.push({ key: capa.issueKey, checkpoint: cp, verdict: ev.result.verdict, action: d.action });
    console.log(`[verify] ${capa.issueKey} day ${cp} as of ${ev.to}: ${ev.result.verdict} -> ${d.action}`);
    if (d.stop) break;
  }
  return out;
}

export { VERDICTS };
