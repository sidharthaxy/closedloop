// "Load demo factory" and "Remove demo data" (M8, guide part 1). Queue jobs, run as the app.
//
// Load, in phases (one queue event each, so the Demo tab shows progress and no event runs long):
//   import   the four demo CSV files through the real import code, as one batch tagged demo
//   detect   real detection: a first scan as of week 8, then as of today, which evaluates every
//            week since (as the daily trigger would have, week after week): the 9 past spikes, the
//            L2_S18 spike and the L2_S32 shift B spike each open a CAPA, all tagged with the batch
//   history  the plant's past decisions on those CAPAs: root cause, the SOP change that was
//            published (a history row: those pages and versions predate ClosedLoop), and for L2_S18
//            the manual close as "operator error". Each CAPA gets a comment saying so.
//   verify   real verification as of today: past fixes get their day 30, 60 and 90 verdicts from the
//            line data and close FIXED; L2_S18's clock starts today
//   finish   shift supervisors (the person who loaded, where none is set) and the bundled ML scores,
//            unless uploaded (real) scores are in use
// The SOP pages were created by the resolver, as the user, before the first phase was queued.
//
// Remove: deletes the demo's Jira issues (ClosedLoop created them all for the demo; if Jira refuses a
// delete, the issue is closed with a comment instead), every demo row, the demo supervisors and the
// simulated date. The Confluence pages are deleted by the resolver, as the user.
//
// Settings: 'demo.state' (progress and what was created), 'demo.lock' (the batch id while demo data
// exists or is being loaded or removed: loading twice never duplicates).

import { userMessage } from '../lib/plainError.js';
import * as importDb from '../db/importQueries.js';
import * as detectionDb from '../db/detectionQueries.js';
import * as demoDb from '../db/demoQueries.js';
import { deleteSetting, getSetting, setSetting } from '../db/queries.js';
import { countSqlRequests } from '../db/sqlCount.js';
import { buildDemoFactory, SHIFTS, SOP_PAGES } from '../demo/factory.js';
import { ML_STATION_SCORES } from '../demo/mlStationScores.js';
import { realScoresActive } from '../db/mlScoreQueries.js';
import { capaJiraClient } from '../jira/capa.js';
import { doc, pct, STAGE } from '../jira/capaText.js';
import { CATEGORIES } from '../engine/rootCause.js';
import { readSupervisors, SUPERVISORS_KEY } from '../capa/approval.js';
import { importText } from './loadAgentFixture.js';
import { defaultDeps as detectDeps, detectJob, foundText, loadConfig } from './detect.js';
import { defaultDeps as verifyDeps, RUN_KEY, runVerification, verifyBatchJob } from './verify.js';
import { todayUtc } from '../lib/asOf.js';

export const DEMO_STATE_KEY = 'demo.state';
export const DEMO_LOCK_KEY = 'demo.lock';
export const HISTORY_PAGE = 'history'; // page_id of past SOP changes whose page is not in the demo

export const LOAD_PHASES = [
  { id: 'pages', label: 'SOP pages in the QMS space' },
  { id: 'import', label: 'Line data, defects, roster and training, through the import' },
  { id: 'detect', label: 'Detection over 44 weeks of line data' },
  { id: 'history', label: 'The plant’s past decisions on those CAPAs' },
  { id: 'verify', label: 'Day 30, 60 and 90 checks of the past fixes' },
  { id: 'finish', label: 'Shift supervisors and station risk scores' },
];
const NEXT = { import: 'detect', detect: 'history', history: 'verify', verify: 'finish', finish: null };

const t = (s) => ({ type: 'text', text: s });
const para = (...parts) => ({ type: 'paragraph', content: parts.map((x) => (typeof x === 'string' ? t(x) : x)) });
const bold = (s) => ({ type: 'text', text: s, marks: [{ type: 'strong' }] });

export const defaultDeps = () => ({
  importDb,
  detectionDb,
  db: demoDb,
  jira: capaJiraClient,
  loadConfig: () => loadConfig(),
  getSetting,
  setSetting,
  deleteSetting,
  enqueue: async (type, data) => (await import('./jobRunner.js')).enqueueJob(type, data),
  detect: (asOf) => detectJob({ reason: 'demo', retryCount: 2 }, { ...detectDeps(), asOf: async () => asOf }),
  verify: async (asOf) => {
    const deps = verifyDeps();
    const local = { ...deps, enqueue: async (type, body) => verifyBatchJob(body, local) };
    await runVerification(asOf, { reason: 'demo' }, local);
    return deps.loadRun();
  },
  mlScores: ML_STATION_SCORES,
  realScoresActive,
  countSql: countSqlRequests,
  today: todayUtc,
  now: () => new Date().toISOString(),
});

export async function readDemoState(get = getSetting) {
  try { return JSON.parse((await get(DEMO_STATE_KEY)) ?? 'null'); } catch (e) { return null; }
}

/** The history comment on a past CAPA. */
function historyComment(h) {
  const c = h.sopChange;
  if (h.closedManually) {
    return doc(
      para(bold('Plant history (demo factory). '), `Closed by hand on ${h.decidedOn} as "operator error": refresher training on ${c.sopCode} v${c.newVersion}, re-issued unchanged on ${c.publishedOn}. No systemic cause was recorded.`),
      para('ClosedLoop keeps verifying a CAPA closed this way: its clock starts when 90% of the shift has done the refresher.'),
    );
  }
  return doc(
    para(bold('Plant history (demo factory). '), `Root cause recorded on ${h.decidedOn}: ${CATEGORIES[h.category] ?? h.category}. ${h.systemicCause}`),
    para(`Fix: ${c.sopCode} v${c.newVersion}, step ${c.stepNo}, published ${c.publishedOn}: "${c.afterText}"`),
    para('ClosedLoop checks it at day 30, 60 and 90 from the line data.'),
  );
}

/** One phase of "Load demo factory". body: { batchId, phase, accountId, displayName }. */
export async function demoLoadJob(body, deps = defaultDeps()) {
  const { batchId, phase } = body;
  const state = await readDemoState(deps.getSetting);
  if (!state || state.batchId !== batchId || !['QUEUED', 'RUNNING'].includes(state.status)) {
    console.log(`[demo] phase ${phase} of ${batchId} skipped: the demo state moved on`);
    return state;
  }
  const sqlCount = deps.countSql();
  const step = state.steps.find((s) => s.id === phase);
  Object.assign(state, { status: 'RUNNING', phase });
  step.status = 'RUNNING';
  await deps.setSetting(DEMO_STATE_KEY, JSON.stringify(state));

  try {
    step.detail = await PHASES[phase](state, body, deps);
    step.status = 'DONE';
  } catch (e) {
    console.error(`[demo] ${phase}: ${e?.stack ?? e}${e?.context?.debug?.message ? ` (${e.context.debug.message})` : ''}`);
    step.status = 'FAILED';
    step.detail = userMessage(e, `"${step.label}"`);
    Object.assign(state, { status: 'FAILED', message: `Stopped at "${step.label}": ${step.detail} Remove demo data, then load it again.`, finishedAt: deps.now() });
  }
  state.sql = { ...(state.sql ?? {}), [phase]: sqlCount() + 1 }; // + the state write below
  state.sqlTotal = Object.values(state.sql).reduce((n, v) => n + v, 0);
  const next = state.status === 'RUNNING' ? NEXT[phase] : null;
  if (state.status === 'RUNNING' && !next) {
    Object.assign(state, { status: 'DONE', phase: null, finishedAt: deps.now() });
    state.message = doneMessage(state);
  }
  await deps.setSetting(DEMO_STATE_KEY, JSON.stringify(state));
  if (next) await deps.enqueue('demoLoad', { ...body, phase: next });
  console.log(`[demo] ${phase}: ${step.status}${step.detail ? ` – ${step.detail}` : ''} (${state.sql[phase]} SQL requests)`);
  return state;
}

function doneMessage(state) {
  const past = state.capas.filter((c) => c.role === 'past');
  const fixed = past.filter((c) => c.outcome === 'FIXED').length;
  return `Loaded: ${state.counts?.stations ?? 0} stations, ${past.length + 1} past CAPAs (${fixed} verified fixed, ${state.operatorErrorKey} closed as operator error), and the Line 2 spike: ${state.storyKey}.`;
}

const PHASES = {
  async import(state, body, deps) {
    const f = buildDemoFactory(state.today);
    const out = [];
    for (const [i, file] of f.files.entries()) {
      const row = await importText(deps.importDb, file, { batchId: state.batchId, id: i === 0 ? state.batchId : undefined, today: state.today, demo: true, createdBy: body.accountId ?? null });
      out.push(`${file.fileName}: ${row.rows_total} rows`);
      if (row.status !== 'DONE') throw new Error(`${file.fileName} was not imported (${row.status}): ${row.message} ${(row.errors_json ?? '').slice(0, 400)}`);
    }
    state.counts = { stations: f.stations.length, lines: f.lines.length, weeks: f.pastWeeks.length, futureWeeks: f.futureWeeks.length };
    return out.join('; ');
  },

  async detect(state, _body, deps) {
    const f = buildDemoFactory(state.today);
    const first = await deps.detect(f.firstScanAsOf);
    if (!['DONE'].includes(first.status)) throw new Error(`detection as of ${f.firstScanAsOf}: ${first.message}`);
    const run = await deps.detect(state.today);
    if (run.status !== 'DONE') throw new Error(`detection as of ${state.today}: ${run.message}`);
    // Past imports shows this result on the demo's bad-parts file (detection ran here, not per import).
    if (deps.detectionDb.setBatchFound) {
      await deps.detectionDb.setBatchFound(state.batchId, foundText({ ...run, created: [...first.created, ...run.created], attached: [...first.attached, ...run.attached], watch: [...first.watch, ...run.watch] }));
    }
    return `${run.weeksEvaluated} station-weeks evaluated; ${run.created.length} CAPAs opened (${run.created.map((c) => c.key).join(', ')}).`;
  },

  async history(state, _body, deps) {
    const f = buildDemoFactory(state.today);
    const capas = (await deps.detectionDb.loadCapas()).filter((c) => c.batchId === state.batchId);
    const find = (station, shift, code) => capas.find((c) => c.stationCode === station && c.shift === shift && c.defectCode === code);
    const pageOf = (station) => state.pages.find((p) => p.station === station)?.id ?? HISTORY_PAGE;
    state.capas = [];
    for (const h of f.history) {
      const capa = find(h.station, h.shift, h.code);
      if (!capa) throw new Error(`detection did not open the expected CAPA for ${h.station} shift ${h.shift} ${h.code}`);
      const c = h.sopChange;
      await deps.detectionDb.updateCapa(capa.issueKey, { rootCauseCategory: h.category, systemicCause: h.systemicCause });
      await deps.db.insertHistorySopChange({
        id: `${state.batchId.slice(0, 20)}-${capa.issueKey}`, capaKey: capa.issueKey, pageId: pageOf(h.station),
        baseVersion: c.baseVersion, stepNo: c.stepNo, afterText: c.afterText, reason: c.reason, sopCode: c.sopCode,
        newVersion: c.newVersion, publishedOn: c.publishedOn, batchId: state.batchId,
      });
      await deps.jira.addComment(capa.issueKey, historyComment(h));
      await deps.jira.mergeProperty(capa.issueKey, { rootCause: { category: h.category, systemicCause: h.systemicCause, proposedBy: null, pickedBy: null }, demo: true });
      if (h.closedManually) {
        await deps.detectionDb.updateCapa(capa.issueKey, { stage: STAGE.CLOSED_MANUAL, outcome: 'CLOSED_MANUAL', closedOn: h.decidedOn });
        await deps.jira.transitionToCategory(capa.issueKey, 'done');
        await deps.jira.mergeProperty(capa.issueKey, { stage: STAGE.CLOSED_MANUAL });
        state.operatorErrorKey = capa.issueKey;
      }
      state.capas.push({ key: capa.issueKey, station: h.station, shift: h.shift, code: h.code, role: h.closedManually ? 'operatorError' : 'past', expected: h.expected });
    }
    for (const h of f.inFlight) {
      const capa = find(h.station, h.shift, h.code);
      if (!capa) throw new Error(`detection did not open the expected CAPA for ${h.station} shift ${h.shift} ${h.code}`);
      await deps.detectionDb.updateCapa(capa.issueKey, { rootCauseCategory: h.category, systemicCause: h.systemicCause });
      await deps.jira.mergeProperty(capa.issueKey, { rootCause: { category: h.category, systemicCause: h.systemicCause, proposedBy: null, pickedBy: null }, demo: true });
      const lines = [para(bold('Plant history (demo factory). '), `Root cause recorded on ${h.decidedOn}: ${CATEGORIES[h.category] ?? h.category}. ${h.systemicCause}`)];
      if (h.sopChange) {
        const c = h.sopChange;
        await deps.db.insertHistorySopChange({
          id: `${state.batchId.slice(0, 20)}-${capa.issueKey}`, capaKey: capa.issueKey, pageId: pageOf(h.station),
          baseVersion: c.baseVersion, stepNo: c.stepNo, afterText: c.afterText, reason: c.reason, sopCode: c.sopCode,
          newVersion: c.newVersion, publishedOn: c.publishedOn, batchId: state.batchId,
        });
        lines.push(para(`Fix approved: ${c.sopCode} v${c.newVersion}, step ${c.stepNo}, published ${c.publishedOn}. The proof clock starts when 90% of shift ${h.shift} has trained on it.`));
        await deps.jira.transitionToCategory(capa.issueKey, 'indeterminate', 'new');
      }
      if (h.stage === 'MANAGER') {
        await deps.detectionDb.updateCapa(capa.issueKey, { reopenCount: 2, lastReopenOn: h.reopenedOn, escalated: true });
        await deps.jira.mergeProperty(capa.issueKey, { escalated: true });
        lines.push(para('Reopened twice: two earlier fixes did not hold at their checks. ClosedLoop handed it to a manager on ' + h.reopenedOn + '.'));
        await deps.jira.transitionToCategory(capa.issueKey, 'indeterminate', 'new');
      }
      await deps.jira.addComment(capa.issueKey, doc(...lines));
      state.capas.push({ key: capa.issueKey, station: h.station, shift: h.shift, code: h.code, role: 'inFlight', expected: h.stage });
    }
    const story = find(f.story.station, f.story.shift, f.story.code);
    if (!story) throw new Error(`detection did not open the CAPA for the ${f.story.station} shift ${f.story.shift} spike`);
    state.storyKey = story.issueKey;
    state.capas.push({ key: story.issueKey, station: f.story.station, shift: f.story.shift, code: f.story.code, role: 'story', expected: 'INVESTIGATE', ps: story.ps });
    const extra = capas.filter((c) => !state.capas.some((x) => x.key === c.issueKey)).map((c) => c.issueKey);
    if (extra.length) state.warnings = [...(state.warnings ?? []), `Detection also opened ${extra.join(', ')}.`];
    return `${f.history.length} past CAPAs recorded; ${story.issueKey} is the Line 2 spike (${pct(story.ps)} on shift B).`;
  },

  async verify(state, _body, deps) {
    const run = await deps.verify(state.today);
    const capas = await deps.detectionDb.loadCapas();
    const warnings = [];
    for (const c of state.capas) {
      const row = capas.find((x) => x.issueKey === c.key);
      c.outcome = row?.outcome ?? null;
      c.stage = row?.stage ?? null;
      c.effectiveDate = row?.effectiveDate ?? null;
      if (c.role === 'past' && c.outcome !== 'FIXED') warnings.push(`${c.key} (${c.station}) is ${c.stage}, not closed FIXED.`);
      if (c.role === 'operatorError' && c.effectiveDate !== state.today) warnings.push(`${c.key} (${c.station}) clock did not start today.`);
    }
    if (warnings.length) state.warnings = [...(state.warnings ?? []), ...warnings];
    if (run?.errors?.length) state.warnings = [...(state.warnings ?? []), ...run.errors.map((x) => `${x.key}: ${x.message}`)];
    const fixed = state.capas.filter((c) => c.role === 'past' && c.outcome === 'FIXED').length;
    return `${run?.verdicts?.length ?? 0} checkpoint verdicts; ${fixed} past CAPAs closed FIXED.`;
  },

  async finish(state, body, deps) {
    const notes = [];
    // Supervisors: every line and shift of the demo without one gets the person who loaded the demo,
    // so every training task can be assigned. Only these are removed with the demo.
    if (body.accountId) {
      const set = await readSupervisors(deps.getSetting);
      const f = buildDemoFactory(state.today);
      const added = [];
      for (const line of f.lines) {
        for (const shift of SHIFTS) {
          const key = `${line}|${shift}`;
          if (set[key]) continue;
          set[key] = { accountId: body.accountId, displayName: body.displayName ?? null, demo: true };
          added.push(key);
        }
      }
      if (added.length) await deps.setSetting(SUPERVISORS_KEY, JSON.stringify(set));
      state.supervisorsSet = added;
      notes.push(added.length ? `${body.displayName ?? 'You'} set as supervisor of ${added.length} line shifts` : 'every line shift already had a supervisor');
    } else {
      notes.push('no supervisor set (unknown user)');
    }
    const scores = deps.mlScores ?? [];
    if (scores.length && deps.realScoresActive && await deps.realScoresActive()) {
      notes.push('uploaded station scores are in use, so the bundled demo scores were not loaded');
      state.ml = 0;
    } else if (scores.length) {
      const ids = new Map((await deps.importDb.loadStations()).map((s) => [s.code, s.id]));
      const rows = scores.filter((x) => ids.has(x.stationCode)).map((x) => ({ ...x, stationId: ids.get(x.stationCode) }));
      await deps.db.insertMlScores(rows);
      notes.push(`ML scores for ${rows.length} stations`);
      state.ml = rows.length;
    } else {
      notes.push('no ML scores bundled (ml/ml_station_scores.csv): the agent ranks by plain failure rate');
      state.ml = 0;
    }
    return `${notes.join('; ')}.`;
  },
};

/** "Remove demo data", as the app. body: { batchId }. */
export async function demoRemoveJob({ batchId }, deps = defaultDeps()) {
  const sqlCount = deps.countSql();
  const state = (await readDemoState(deps.getSetting)) ?? { batchId };
  const out = { deleted: [], closed: [], errors: [] };
  const capaKeys = await deps.db.demoCapaKeys(batchId);
  const taskKeys = await deps.db.demoTaskKeys(batchId, capaKeys);
  // Every one was created by ClosedLoop for the demo: delete it. If Jira refuses, close it with a comment.
  for (const key of [...taskKeys, ...capaKeys]) {
    try {
      await deps.jira.deleteIssue(key);
      out.deleted.push(key);
    } catch (e) {
      try {
        await deps.jira.addComment(key, doc(para('Demo data removed: ClosedLoop could not delete this demo issue (', t(userMessage(e, 'deleting the issue')), '), so it closes it instead.')));
        await deps.jira.transitionToCategory(key, 'done');
        out.closed.push(key);
      } catch (e2) {
        console.error(`[demo] ${key}: ${e2?.message}`);
        out.errors.push(`${key}: ${userMessage(e2, `closing ${key}`)}`);
      }
    }
  }
  const rows = await deps.db.deleteDemoRows(batchId, capaKeys);
  // Supervisors the demo set; the simulated date; the last verification run (it named demo CAPAs).
  const set = await readSupervisors(deps.getSetting);
  for (const k of Object.keys(set)) if (set[k]?.demo) delete set[k];
  await deps.setSetting(SUPERVISORS_KEY, JSON.stringify(set));
  await deps.setSetting('simDate', '');
  await deps.deleteSetting(RUN_KEY);
  const total = Object.values(rows).reduce((n, v) => n + v, 0);
  const done = {
    ...state,
    status: out.errors.length ? 'REMOVE_FAILED' : 'REMOVED',
    finishedAt: deps.now(),
    removed: { issuesDeleted: out.deleted.length, issuesClosed: out.closed, rows, pages: state.removedPages ?? null },
    message: `Removed ${out.deleted.length} Jira issues${out.closed.length ? `, closed ${out.closed.join(', ')}` : ''} and ${total} rows${state.removedPages ? `; ${state.removedPages} Confluence pages deleted` : ''}. The simulated date is back to today.`
      + (out.errors.length ? ` Not done: ${out.errors.join('; ')}. Remove again to retry.` : ''),
  };
  done.removeSql = sqlCount() + 3;
  await deps.setSetting(DEMO_STATE_KEY, JSON.stringify(done));
  if (!out.errors.length) await deps.deleteSetting(DEMO_LOCK_KEY);
  console.log(`[demo] remove ${batchId}: ${done.message} (${done.removeSql} SQL requests)`);
  return done;
}

export { SOP_PAGES };
