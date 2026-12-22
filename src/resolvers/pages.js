// Resolvers for the redesigned pages: Overview, Problems and Demo tabs of the ClosedLoop page, and
// the CAPA panel on each ticket. Read-only: they shape database rows with src/lib/present.js.
// Every read of weekly data stops at the working date (simDate or today).

import { closeView } from '../capa/close.js';
import * as adb from '../db/auditQueries.js';
import { scorecardView } from '../engine/scorecard.js';
import { buildSeries, TOTAL } from '../engine/detection.js';
import * as vdb from '../db/verificationQueries.js';
import { recentSignals } from '../db/detectionQueries.js';
import { RULE_TEXT } from '../jira/capaText.js';
import { getSimDate, todayUtc } from '../lib/asOf.js';
import { loadVerdictCfg, RUN_KEY } from '../jobs/verify.js';
import { getSetting } from '../db/queries.js';
import { proposalsOf } from '../db/agentQueries.js';
import { approvedChange, readSupervisors, supervisorKey } from '../capa/approval.js';
import { versionInForce } from '../actions/views.js';
import { sopCodeForStation } from '../confluence/sopTable.js';
import { readDemoState } from '../jobs/demoFactory.js';
import { publicDemoState } from './demo.js';
import {
  addDays, blameNote, capaPanel, daysBetween, defectLabel, demoCards, demoSteps, headline, overview, problemStage, rateChart, stationLabel,
  sliderOrigin, problemSentence, verdictBadge,
} from '../lib/present.js';
import { plantTrend } from '../lib/trend.js';

const asOfNow = async () => (await getSimDate()) ?? todayUtc();
const readJson = async (key) => {
  try {
    const raw = await getSetting(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
};

/** Latest verdict of each CAPA's current clock (or its latest at all when the clock stopped). */
export function lastVerdicts(capas, verdicts) {
  const out = new Map();
  for (const c of capas) {
    const mine = verdicts.filter((v) => v.capaKey === c.issueKey);
    const clock = c.effectiveDate ? mine.filter((v) => v.effectiveDate === c.effectiveDate) : mine;
    if (clock.length) out.set(c.issueKey, clock[0]); // newest first
  }
  return out;
}

async function chartFor(capa, asOf) {
  if (!capa) return null;
  const from = addDays(capa.baselineStart ?? capa.spikeStart ?? asOf, -7);
  const [production, defects] = await Promise.all([
    vdb.loadProduction([capa.stationId], from, asOf), vdb.loadDefects([capa.stationId], from, asOf),
  ]);
  const series = buildSeries(production, defects);
  const rows = (series.find((s) => s.shift === capa.shift && s.code === capa.defectCode)
    ?? series.find((s) => s.shift === capa.shift && s.code === TOTAL))?.rows ?? [];
  return rateChart(capa, rows);
}

export function definePageResolvers(resolver, { pendingMigrations }) {
  /** Overview tab. */
  resolver.define('getOverview', async () => {
    const pending = await pendingMigrations();
    if (pending.length) return { pending };
    const asOf = await asOfNow();
    const [capas, verdicts, sopChanges, stations, demo, weekly] = await Promise.all([
      vdb.loadCapas(), vdb.recentVerdicts(200), vdb.allSopChanges(), vdb.loadStations(), vdb.demoLoaded(), vdb.plantWeekly(asOf),
    ]);
    const view = overview({ capas, verdicts, sopChanges, asOf });
    const trend = plantTrend({ rows: weekly, capas, asOf });
    const chart = await chartFor(capas.find((c) => c.issueKey === view.chartKey), asOf);
    // "Fixes that held" uses the scorecard's own count (M9), so the two never disagree.
    const score = scorecardView({ capas, verdicts: await adb.allVerdicts(), proposals: await adb.allProposals() });
    const fixes = { held: score.held.count, failed: score.failed.count, total: score.held.count + score.failed.count, note: score.note };
    return { pending: [], ...view, fixes, chart, trend, stationCount: stations.length, demo };
  });

  /** Scorecard tab (M9): computed from the verdicts table each time; every number names its CAPAs. */
  resolver.define('getScorecard', async () => {
    const pending = await pendingMigrations();
    if (pending.length) return { pending };
    const asOf = await asOfNow();
    const [capas, verdicts, proposals] = await Promise.all([vdb.loadCapas(), adb.allVerdicts(), adb.allProposals()]);
    const view = scorecardView({ capas, verdicts, proposals });
    const keys = new Set(view.attempts.map((a) => a.key));
    for (const k of view.operatorError.checking) keys.add(k);
    const info = Object.fromEntries(capas.filter((c) => keys.has(c.issueKey)).map((c) => [c.issueKey, {
      station: stationLabel(c.stationCode ?? c.stationId), shift: c.shift, defect: defectLabel(c.defectCode), demo: Boolean(c.demo),
    }]));
    const { attempts, ...rest } = view;
    const capaCount = capas.filter((c) => !['UNDONE', 'DELETED'].includes(c.stage)).length;
    return { pending: [], asOf, simulated: Boolean(await getSimDate()), ...rest, attempts, info, capaCount };
  });

  /** Problems tab: every CAPA with its stage, the latest check, and the stations being watched. */
  resolver.define('getProblems', async () => {
    const pending = await pendingMigrations();
    if (pending.length) return { pending, rows: [], watch: [] };
    const asOf = await asOfNow();
    const [capas, verdicts, sopChanges, signals] = await Promise.all([
      vdb.loadCapas(), vdb.recentVerdicts(200), vdb.allSopChanges(), recentSignals(60),
    ]);
    const view = overview({ capas, verdicts, sopChanges, asOf });
    const last = lastVerdicts(capas, verdicts);
    const rows = capas.map((c) => {
      const mine = sopChanges.filter((s) => s.capaKey === c.issueKey);
      const stage = problemStage(c, mine);
      return {
        key: c.issueKey, stage, headline: headline(c), sentence: problemSentence(c, last.get(c.issueKey) ?? null, stage, mine),
        badge: verdictBadge(last.get(c.issueKey)?.verdict), note: blameNote(c), reopenCount: c.reopenCount,
        effectiveDate: c.effectiveDate, day: c.effectiveDate && asOf >= c.effectiveDate ? daysBetween(c.effectiveDate, asOf) : null,
      };
    }).filter((r) => r.stage).sort((a, b) => (a.key < b.key ? 1 : -1));
    // One row per station, shift and week (a week can signal on the total and on a defect code).
    const seen = new Set();
    const watch = signals.filter((s) => s.status === 'WATCH' || s.status === 'REVIEW').filter((s) => {
      const k = `${s.stationId}|${s.shift}|${s.weekStart}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 20).map((s) => ({
      id: s.id, stationCode: s.stationCode, shift: s.shift, week: s.weekStart, defectCode: s.defectCode,
      expected: s.details?.expectedDefects ?? null, defects: s.defects, parts: s.parts, review: s.status === 'REVIEW',
    }));
    return { pending: [], asOf, stages: view.stages, rows, watch };
  });

  /** Demo tab: the 6 steps, the slider's origin and the CAPA cards. */
  resolver.define('getDemo', async () => {
    const pending = await pendingMigrations();
    if (pending.length) return { pending, steps: [], cards: [] };
    const today = todayUtc();
    const simDate = await getSimDate();
    const [capas, verdicts, sopChanges, factory] = await Promise.all([
      vdb.loadCapas(), vdb.recentVerdicts(200), vdb.allSopChanges(), readDemoState(getSetting),
    ]);
    const proposals = factory?.storyKey ? await proposalsOf(factory.storyKey) : [];
    const origin = sliderOrigin(capas, verdicts, today);
    return {
      pending: [], today, simDate, asOf: simDate ?? today, origin,
      day: daysBetween(origin, simDate ?? today),
      steps: demoSteps({ factory, capas, verdicts, sopChanges, proposals }),
      factory: publicDemoState(factory),
      cards: demoCards(capas, lastVerdicts(capas, verdicts), today, { demoBatchId: factory?.batchId ?? null, sopChanges }),
      verdicts: verdicts.slice(0, 20),
      run: await readJson(RUN_KEY),
      fixture: await readJson('fixture.lastRun'),
      agentFixture: await readJson('fixture.agent'),
    };
  });

  /**
   * The CAPA panel. The issue comes from the invocation context (Jira says which ticket is open),
   * never from the payload.
   */
  resolver.define('getCapaPanel', async ({ context }) => {
    const key = context?.extension?.issue?.key;
    if (!key) return { error: 'Open this panel from a CAPA ticket.' };
    const pending = await pendingMigrations();
    if (pending.length) return { pending };
    const capa = await vdb.getCapa(key);
    if (!capa) return { missing: true, key };
    const asOf = await asOfNow();
    const [all, changes, roster, cfg, rules] = await Promise.all([
      vdb.recentVerdicts(200), vdb.allSopChanges(), vdb.activeRosterByShift(capa.stationId), loadVerdictCfg(), vdb.openingRules(key),
    ]);
    const verdicts = all.filter((v) => v.capaKey === key).reverse();
    const sopChanges = changes.filter((c) => c.capaKey === key);
    const proposals = await proposalsOf(key);
    // Coverage on the new version once a person approved a change; before that, on the version in force.
    const approved = approvedChange(sopChanges, capa);
    const stationKeys = new Set((await vdb.loadCapas()).filter((c) => c.stationId === capa.stationId).map((c) => c.issueKey));
    const atStation = changes.filter((c) => stationKeys.has(c.capaKey) && c.sopCode);
    const sopCode = approved?.sopCode ?? atStation[atStation.length - 1]?.sopCode ?? sopCodeForStation(capa.stationCode ?? '');
    const training = await vdb.trainingFor(sopCode, asOf);
    const version = approved?.newVersion
      ?? versionInForce({ approved: atStation.filter((c) => c.sopCode === sopCode && c.status === 'APPROVED'), training, asOf }).version;
    const trained = new Set(training.filter((t) => version !== null && t.version >= version).map((t) => t.operatorId));
    const supervisors = await readSupervisors(getSetting);
    const caller = context?.accountId ?? null;
    const coverage = [...roster.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([shift, ops]) => {
      const sup = supervisors[supervisorKey(capa.stationCode, shift)] ?? null;
      return {
        shift, active: ops.length, trained: ops.filter((o) => trained.has(o)).length,
        // Operator ids only, to mark training; never names.
        toTrain: approved ? ops.filter((o) => !trained.has(o)).sort() : [],
        supervisor: sup?.displayName ?? null, canMark: !sup || sup.accountId === caller,
      };
    });
    const view = capaPanel({
      capa, verdicts, sopChanges, coverage, cfg, rules: rules.map((r) => RULE_TEXT[r] ?? r),
      proposal: proposals[proposals.length - 1] ?? null,
      coverageOf: version !== null ? { sopCode, version, isNew: Boolean(approved) } : null,
    });
    let close = null;
    try { close = await closeView({ capaKey: key, accountId: caller }); } catch (e) { console.error(`[panel] close view ${key}: ${e.message}`); }
    return { ...view, asOf, simulated: Boolean(await getSimDate()), close };
  });
}
