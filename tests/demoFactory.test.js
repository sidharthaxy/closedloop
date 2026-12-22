// The demo factory from start to finish, offline (M8): "Load demo factory" runs every phase through
// the real import, detection and verification code against an in-memory database and Jira; then the
// story's approval and the time slider; then "Remove demo data".

import { problemStage } from '../src/lib/present.js';
import { describe, expect, it } from 'vitest';
import { demoLoadJob, demoRemoveJob, DEMO_STATE_KEY, LOAD_PHASES, readDemoState } from '../src/jobs/demoFactory.js';
import { detectJob } from '../src/jobs/detect.js';
import { runVerification, verifyBatchJob } from '../src/jobs/verify.js';
import { buildDemoFactory, operatorId, sopPageStorage, SOP_PAGES } from '../src/demo/factory.js';
import { readSop } from '../src/confluence/sopTable.js';
import { addDays } from '../src/engine/verification.js';
import { unsourcedQuantities } from '../src/engine/quantities.js';
import { storageText } from '../src/actions/draftSopChange.js';
import { fakeCapaJira, fakeDb, withDetection, withVerification } from './helpers/importHarness.js';

const CFG = { projectKey: 'CAPA', issueTypeId: '10050', minExpected: 5, baselineWeeks: 8 };

function demoStub(db) {
  const t = db.t;
  const tagged = (batchId) => (r) => r.batchId === batchId || r.demo === true || r.demo === 1;
  return {
    async insertHistorySopChange(c) {
      if (!t.sopChanges.some((x) => x.id === c.id)) t.sopChanges.push({ ...c, status: 'APPROVED', demo: true });
    },
    async demoCapaKeys(batchId) { return t.capas.filter(tagged(batchId)).map((c) => c.issueKey); },
    async demoTaskKeys() { return (t.tasks ?? []).map((x) => x.key); },
    async insertMlScores(rows) { t.ml = rows; },
    async deleteDemoRows(batchId, keys) {
      const out = {};
      const drop = (name, m) => {
        let n = 0;
        for (const [k, r] of m) if (tagged(batchId)(r)) { m.delete(k); n += 1; }
        out[name] = n;
      };
      for (const [k, v] of t.verdicts) if (keys.includes(v.capaKey)) t.verdicts.delete(k);
      t.sopChanges = t.sopChanges.filter((c) => !keys.includes(c.capaKey) && !tagged(batchId)(c));
      const demoStations = t.stations.filter((s) => s.demo).map((s) => s.id);
      for (const [k, s] of t.signals) if (demoStations.includes(s.stationId)) t.signals.delete(k);
      t.capas = t.capas.filter((c) => !tagged(batchId)(c));
      drop('production_weekly', t.production);
      drop('defects_weekly', t.defects);
      drop('roster', t.roster);
      drop('sop_training', t.training);
      for (const [k, i] of t.imports) if (i.batch_id === batchId || i.demo) t.imports.delete(k);
      t.stations = t.stations.filter((s) => !s.demo);
      t.lines = t.lines.filter((l) => !l.demo || t.stations.some((s) => s.lineId === l.id));
      return out;
    },
  };
}

async function site(today) {
  const db = withVerification(withDetection(fakeDb()));
  const jira = fakeCapaJira();
  const settings = new Map();
  const getSetting = async (k) => settings.get(k) ?? null;
  const setSetting = async (k, v) => { settings.set(k, v); };
  const queue = [];
  let verifyRun = null;
  const vdeps = {
    db, jira, getSetting: async () => null,
    saveRun: async (r) => { verifyRun = JSON.parse(JSON.stringify(r)); },
    loadRun: async () => (verifyRun ? JSON.parse(JSON.stringify(verifyRun)) : null),
    enqueue: async (type, body) => verifyBatchJob(body, vdeps),
    today: () => today, now: () => `${today}T06:00:00Z`,
  };
  const deps = {
    importDb: db, detectionDb: db, db: demoStub(db), jira,
    loadConfig: async () => CFG, getSetting, setSetting, deleteSetting: async (k) => { settings.delete(k); },
    enqueue: async (type, body) => { queue.push({ type, body }); },
    detect: (asOf) => detectJob({ reason: 'demo', retryCount: 2 }, {
      db, jira, loadConfig: async () => CFG, saveRun: async () => {}, now: () => `${today}T06:00:00Z`, asOf: async () => asOf,
    }),
    verify: async (asOf) => { await runVerification(asOf, { reason: 'demo' }, vdeps); return verifyRun; },
    mlScores: [],
    countSql: () => () => 0,
    today: () => today,
    now: () => `${today}T06:00:00Z`,
  };
  const batchId = 'batch-0123456789abcdef';
  const pages = Object.keys(SOP_PAGES).map((station, i) => ({ station, id: String(900 + i), title: SOP_PAGES[station].title }));
  /** What the resolver does, then the queued phases one after another. */
  const load = async () => {
    await setSetting(DEMO_STATE_KEY, JSON.stringify({
      batchId, status: 'QUEUED', today, pages, steps: LOAD_PHASES.map((p) => ({ ...p, status: p.id === 'pages' ? 'DONE' : 'WAITING' })),
    }));
    queue.push({ type: 'demoLoad', body: { batchId, phase: 'import', accountId: 'acc-1', displayName: 'Demo User' } });
    while (queue.length) {
      const { type, body } = queue.shift();
      expect(type).toBe('demoLoad');
      await demoLoadJob(body, deps);
    }
    return readDemoState(getSetting);
  };
  const verifyAt = async (asOf) => runVerification(asOf, { reason: 'slider' }, { ...vdeps, today: () => today }).then(() => verifyRun);
  const capa = (key) => db.t.capas.find((c) => c.issueKey === key);
  const verdicts = (key) => [...db.t.verdicts.values()].filter((v) => v.capaKey === key).sort((a, b) => a.checkpoint - b.checkpoint);
  return { db, jira, settings, deps, load, verifyAt, capa, verdicts, batchId, today, getSetting };
}

/** What Approve and "mark trained" do for the story CAPA (M6 code is tested in approval.test.js). */
function approveAndTrain(s, state) {
  const key = state.storyKey;
  s.db.t.sopChanges.push({ id: 'v5', capaKey: key, status: 'APPROVED', sopCode: 'SOP-L2-S32', newVersion: 5, publishedOn: s.today, pageId: '900', batchId: s.batchId });
  for (let i = 1; i <= 7; i += 1) {
    const op = operatorId('L2_S32', 'B', i);
    s.db.t.training.set(`${op}|SOP-L2-S32|5`, { operator: op, sop: 'SOP-L2-S32', version: 5, completedOn: s.today, batchId: s.batchId, demo: true });
  }
}

// A Saturday (the harness's date), a Monday and a Sunday: the weeks line up differently on each.
describe.each(['2026-12-12', '2026-12-14', '2026-12-20'])('demo factory loaded on %s', (today) => {
  it('loads through import, detection and verification: 16 past CAPAs and the Line 2 spike', async () => {
    const s = await site(today);
    const state = await s.load();
    expect(state.status, state.message).toBe('DONE');
    expect(state.warnings ?? []).toEqual([]);
    expect(state.steps.every((x) => x.status === 'DONE')).toBe(true);

    // Everything is tagged with the one batch.
    expect(s.db.t.stations).toHaveLength(25);
    expect(s.db.t.stations.every((x) => x.demo && x.batchId === s.batchId)).toBe(true);
    for (const m of [s.db.t.production, s.db.t.defects, s.db.t.roster, s.db.t.training]) {
      expect([...m.values()].every((r) => r.batchId === s.batchId && r.demo)).toBe(true);
    }
    expect(s.db.t.capas).toHaveLength(20);
    expect(s.db.t.capas.every((c) => c.demo && c.batchId === s.batchId)).toBe(true);
    expect([...s.db.t.signals.values()].every((x) => x.demo)).toBe(true);
    expect([...s.db.t.verdicts.values()].every((v) => v.demo)).toBe(true);

    // The story CAPA: L2_S32 shift B, TORQUE_LOW, open, no clock.
    const story = s.capa(state.storyKey);
    expect(story).toMatchObject({ stationCode: 'L2_S32', shift: 'B', defectCode: 'TORQUE_LOW', stage: 'INVESTIGATE', effectiveDate: null });
    expect(story.ps).toBeCloseTo(110 / 4000);

    // Past CAPAs: 15 closed FIXED by verification, with day 30 and 60 HOLDING first.
    const past = state.capas.filter((c) => c.role === 'past');
    expect(past).toHaveLength(15);
    for (const c of past) {
      expect(s.capa(c.key)).toMatchObject({ stage: 'CLOSED', outcome: 'FIXED' });
      expect(s.verdicts(c.key).map((v) => v.verdict)).toEqual(['HOLDING', 'HOLDING', 'FIXED']);
      expect(s.jira.issues.get(c.key).category).toBe('done');
      expect(s.capa(c.key).rootCauseCategory).not.toBe('OPERATOR_ERROR');
    }
    // Open CAPAs part-way through: one each in Investigating, Fixing and Needs a manager.
    const open = state.capas.filter((c) => c.role === 'inFlight');
    expect(open.map((c) => c.expected)).toEqual(['INVESTIGATING', 'FIXING', 'MANAGER']);
    for (const c of open) {
      const changes = [...(Array.isArray(s.db.t.sopChanges) ? s.db.t.sopChanges : s.db.t.sopChanges.values())].filter((x) => x.capaKey === c.key);
      expect(problemStage(s.capa(c.key), changes), c.key).toBe(c.expected);
    }
    // L2_S18: closed as operator error; its clock starts today.
    const oe = s.capa(state.operatorErrorKey);
    expect(oe).toMatchObject({ stationCode: 'L2_S18', stage: 'CLOSED_MANUAL', rootCauseCategory: 'OPERATOR_ERROR', effectiveDate: today });
    expect(s.verdicts(oe.issueKey)).toEqual([]);

    // Past imports: every line and bad-parts row shows a result, never "Checking stations…".
    const lineImports = [...s.db.t.imports.values()].filter((i) => ['line', 'defects'].includes(i.kind));
    expect(lineImports.length).toBeGreaterThan(0);
    expect(lineImports.find((i) => i.kind === 'defects').found).toMatch(/new problems/);

    // Supervisors for every line and shift; no future week is visible yet.
    expect(Object.keys(JSON.parse(s.settings.get('supervisors')))).toEqual(['L1|A', 'L1|B', 'L2|A', 'L2|B', 'L3|A', 'L3|B']);
    expect([...s.db.t.signals.values()].every((x) => x.weekStart <= today)).toBe(true);
  });

  it('runs the story: approve, train, day 30/60/90: the spike CAPA is FIXED and L2_S18 reopens at day 60', async () => {
    const s = await site(today);
    const state = await s.load();
    approveAndTrain(s, state);
    await s.verifyAt(today);
    expect(s.capa(state.storyKey)).toMatchObject({ stage: 'VERIFY', effectiveDate: today });

    await s.verifyAt(addDays(today, 30));
    expect(s.verdicts(state.storyKey).map((v) => v.verdict)).toEqual(['HOLDING']);
    expect(s.verdicts(state.operatorErrorKey).map((v) => v.verdict)).toEqual(['INCONCLUSIVE']);
    expect(s.capa(state.operatorErrorKey).stage).toBe('CLOSED_MANUAL');

    await s.verifyAt(addDays(today, 60));
    expect(s.verdicts(state.storyKey).map((v) => v.verdict)).toEqual(['HOLDING', 'HOLDING']);
    expect(s.verdicts(state.operatorErrorKey).map((v) => v.verdict)).toEqual(['INCONCLUSIVE', 'NOT_FIXED']);
    expect(s.capa(state.operatorErrorKey)).toMatchObject({ stage: 'INVESTIGATE', reopenCount: 1 });
    expect(s.jira.issues.get(state.operatorErrorKey).category).toBe('indeterminate');

    await s.verifyAt(addDays(today, 90));
    expect(s.verdicts(state.storyKey).map((v) => v.verdict)).toEqual(['HOLDING', 'HOLDING', 'FIXED']);
    expect(s.capa(state.storyKey)).toMatchObject({ stage: 'CLOSED', outcome: 'FIXED' });
    expect(s.jira.issues.get(state.storyKey).category).toBe('done');
    // The past fixes are not touched again.
    for (const c of state.capas.filter((x) => x.role === 'past')) expect(s.verdicts(c.key)).toHaveLength(3);
  });

  it('Remove deletes the demo issues and rows and resets the simulated date', async () => {
    const s = await site(today);
    const state = await s.load();
    s.settings.set('simDate', addDays(today, 60));
    s.settings.set('supervisors', JSON.stringify({ ...JSON.parse(s.settings.get('supervisors')), 'L9|A': { accountId: 'mine', displayName: 'Kept' } }));
    const refused = state.capas[0].key;
    s.jira.refuseDelete.add(refused);
    const done = await demoRemoveJob({ batchId: s.batchId }, s.deps);
    expect(done.status).toBe('REMOVED');
    expect(s.jira.deleted).toHaveLength(19);
    expect(done.removed.issuesClosed).toEqual([refused]);
    expect(s.jira.issues.get(refused).category).toBe('done');
    expect(s.db.t.capas).toEqual([]);
    expect(s.db.t.stations).toEqual([]);
    expect(s.db.t.lines).toEqual([]);
    for (const m of [s.db.t.production, s.db.t.defects, s.db.t.roster, s.db.t.training, s.db.t.signals, s.db.t.verdicts]) expect(m.size).toBe(0);
    expect(s.db.t.sopChanges).toEqual([]);
    expect(s.db.t.imports.size).toBe(0);
    expect(s.settings.get('simDate')).toBe('');
    expect(JSON.parse(s.settings.get('supervisors'))).toEqual({ 'L9|A': { accountId: 'mine', displayName: 'Kept' } });
    expect(s.settings.has('demo.lock')).toBe(false);
  });
});

describe('demo factory data', () => {
  it('stays within the import rules and never names an operator', () => {
    const f = buildDemoFactory('2026-12-14');
    const [, ...prod] = f.files[0].text.trim().split('\n');
    expect(prod).toHaveLength(25 * 2 * (44 + 20));
    for (const line of prod) {
      const [, , , parts, defects] = line.split(',');
      expect(Number(defects)).toBeLessThanOrEqual(Number(parts));
    }
    const [, ...roster] = f.files[2].text.trim().split('\n');
    expect(roster.every((r) => /^OP-\d{6},/.test(r))).toBe(true);
    const [, ...training] = f.files[3].text.trim().split('\n');
    expect(training.every((r) => r.split(',')[3] <= '2026-12-14')).toBe(true);
    expect(f.futureWeeks[0] > f.today).toBe(true);
  });

  it('the L2_S32 SOP has no torque in step 4, and its part specification has the drawing value the agent may quote', () => {
    const sop = readSop(sopPageStorage('L2_S32'));
    expect(sop.details).toMatchObject({ sopCode: 'SOP-L2-S32', version: 4 });
    expect(sop.steps[3].instruction).toBe('Run the nutrunner on both bolts until it clicks.');
    expect(unsourcedQuantities(sop.steps[3].instruction, [])).toEqual([]);
    expect(sop.specs[0]).toMatchObject({ row: 1, specification: '25 ± 2 N·m', source: 'Drawing DRW-L2-4471 rev C, note 6' });
    const step = 'Run the nutrunner on both bolts to 25 ± 2 N·m (drawing DRW-L2-4471) and check the reading on the controller.';
    expect(unsourcedQuantities(step, [storageText(sopPageStorage('L2_S32'))])).toEqual([]);
    expect(unsourcedQuantities(step, [storageText(sopPageStorage('L2_S18'))])).not.toEqual([]);
    expect(readSop(sopPageStorage('L2_S18')).specs).toEqual([]);
  });
});

describe('the daily trigger on a simulated date (slider past day 56)', () => {
  const today = '2026-12-14';
  const detectAt = (s, asOf, simulated) => detectJob({ reason: 'daily', retryCount: 2 }, {
    db: s.db, jira: s.jira, loadConfig: async () => CFG, saveRun: async () => {}, now: () => `${today}T06:00:00Z`,
    asOf: async () => asOf, simDate: async () => (simulated ? asOf : null),
  });

  it('opens no second L2_S18 CAPA: before the reopen the signal waits for review, after it attaches', async () => {
    const s = await site(today);
    const state = await s.load();
    approveAndTrain(s, state);
    await s.verifyAt(today);
    const before = s.jira.issues.size;
    const oeKey = state.operatorErrorKey;
    const s18 = s.db.t.stations.find((x) => x.code === 'L2_S18').id;

    // Day 57: L2_S18 is still closed as operator error (it reopens at day 60).
    const day57 = await detectAt(s, addDays(today, 57), true);
    expect(day57.created).toEqual([]);
    expect(s.jira.issues.size).toBe(before);
    const sigs = () => [...s.db.t.signals.values()].filter((x) => x.stationId === s18 && x.weekStart > today);
    expect(sigs().length).toBeGreaterThan(0);
    expect(sigs().every((x) => ['REVIEW', 'WATCH'].includes(x.status) && x.capaKey === null)).toBe(true);
    expect(day57.review.some((r) => r.station === 'L2_S18')).toBe(true);

    // Day 60: verification reopens it; later weeks attach to it, and its spike window stays as it was.
    await s.verifyAt(addDays(today, 60));
    const spike = { spikeEnd: s.capa(oeKey).spikeEnd, spikeN: s.capa(oeKey).spikeN };
    const day70 = await detectAt(s, addDays(today, 70), true);
    expect(day70.created).toEqual([]);
    expect(s.jira.issues.size).toBe(before);
    expect(s.db.t.capas.filter((c) => c.stationCode === 'L2_S18')).toHaveLength(1);
    expect(s.capa(oeKey)).toMatchObject(spike);
  });
});

describe('bundled demo scores vs uploaded (real) scores', () => {
  const today = '2026-12-14';
  const bundled = [{ stationCode: 'L2_S32', shapShare: 0.6, modelMcc: 0.45, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' },
    { stationCode: 'L2_S15', shapShare: 0.4, modelMcc: 0.45, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' }];

  it('loads the bundled scores when no uploaded scores are in use', async () => {
    const s = await site(today);
    s.deps.mlScores = bundled;
    s.deps.realScoresActive = async () => false;
    await s.load();
    expect(s.db.t.ml.map((r) => r.stationCode)).toEqual(['L2_S32', 'L2_S15']);
  });

  it('does not load them while uploaded scores are in use', async () => {
    const s = await site(today);
    s.deps.mlScores = bundled;
    s.deps.realScoresActive = async () => true;
    const state = await s.load();
    expect(s.db.t.ml).toBeUndefined();
    expect(JSON.stringify(state.steps)).toMatch(/uploaded station scores are in use, so the bundled demo scores were not loaded/);
  });
});
