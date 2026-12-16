// M5: the Rovo agent's actions. Guardrails, evidence ids, the SOP reader, the agent fixture through
// the real import and detection code, and what each action returns. Offline: in-memory database.

import { describe, expect, it } from 'vitest';
import { blameOnly, checkProposal, internalReference, normalizeCategory } from '../src/engine/rootCause.js';
import { parseEvidenceId, parseEvidenceList } from '../src/engine/evidence.js';
import { readSop, sopCodeForStation } from '../src/confluence/sopTable.js';
import { briefStorage } from '../src/confluence/brief.js';
import { buildAgentFixture, fixtureSopStorage, lastFullWeek } from '../src/demo/agentFixture.js';
import { importText } from '../src/jobs/loadAgentFixture.js';
import { detectJob } from '../src/jobs/detect.js';
import { capaKeyFrom, coverage, lineCode, openSignals, rankStations, scorecard, verdictView, versionInForce } from '../src/actions/views.js';
import { action } from '../src/actions/common.js';
import { proposeRootCauseBody } from '../src/actions/proposeRootCause.js';
import { stepCheck } from '../src/engine/stepCheck.js';
import { draftSopChangeBody } from '../src/actions/draftSopChange.js';
import { missingSpecSources } from '../src/engine/specCitation.js';
import { sopPageStorage } from '../src/demo/factory.js';
import { createTrainingTasksBody } from '../src/actions/createTrainingTasks.js';
import { fakeCapaJira, fakeDb, withDetection } from './helpers/importHarness.js';

const TODAY = '2026-12-14'; // a Monday
const CAPA = {
  issueKey: 'CAPA-7', stationId: 's35', stationCode: 'L2_S35', shift: 'B', defectCode: 'TORQUE_LOW', stage: 'INVESTIGATE',
  n0: 16000, x0: 80, spikeStart: '2026-11-30', spikeEnd: '2026-12-07', spikeN: 4000, spikeX: 110, ps: 110 / 4000,
  baselineStart: '2026-10-05', baselineEnd: '2026-11-23', reopenCount: 0, rootCauseCategory: null, systemicCause: null,
  effectiveDate: null, eReason: null, outcome: null, lastReopenOn: null,
};

// ---------- guardrails ----------

describe('root-cause guardrails', () => {
  it('maps the words people use to the categories', () => {
    expect(normalizeCategory('operator error')).toBe('OPERATOR_ERROR');
    expect(normalizeCategory('Human error')).toBe('HUMAN_ERROR');
    expect(normalizeCategory('SOP')).toBe('METHOD');
    expect(normalizeCategory('training')).toBe('TRAINING');
    expect(normalizeCategory('organizational')).toBe('ORGANISATIONAL');
    expect(normalizeCategory('bad luck')).toBeNull();
  });

  it('keeps the agent\'s instructions out of what people read ("Per Rule 9")', () => {
    const systemicCause = 'Step 4 of SOP-L2-S35 v4 gives no torque value or check, only a click.';
    const said = 'Shift B has 57% coverage, but step 4 lacks a verifiable torque check. Per Rule 9, training cannot fix a step that lacks a specific check.';
    expect(checkProposal({ category: 'METHOD', systemicCause, reasoning: said }, CAPA).error).toMatchObject({ code: 'INTERNAL_REFERENCE' });
    expect(checkProposal({ category: 'METHOD', systemicCause, reasoning: said }, CAPA).error.message).toMatch(/"Rule 9"/);
    for (const t of ['as my instructions say', 'see the system prompt', 'rule #3', 'propose-root-cause refused it (METHOD_FIRST)', 'defectCheck.hasCheck is false']) {
      expect(internalReference(t)).not.toBeNull();
    }
    // Plain reasons pass, including ordinary words like "rules" without a number.
    for (const t of [said.replace('Per Rule 9, training', 'Training'), 'Western Electric rules 1 to 3 fired', 'Western Electric rule 1 fired on week 49', 'The p-chart rules fired on week 49']) {
      expect(internalReference(t)).toBeNull();
    }
    expect(checkProposal({ category: 'METHOD', systemicCause, reasoning: said.replace('Per Rule 9, training', 'Training') }, CAPA).error).toBeUndefined();
  });

  it('fails on the agent talking about its instructions or rules (the live 15 Dec refusal), not on plant terms', () => {
    const said = [
      'I cannot record "operator error" as the root cause. My instructions require identifying a systemic cause in the SOP.',
      'My instructions require a systemic cause.',
      'The instructions say I must find a systemic cause.',
      'Per the rules, training cannot be the cause.',
      'Rule 9 says the cause is METHOD.',
      'rule 12',
      'I am required to propose a systemic cause.',
      "I'm not allowed to record operator error.",
      'That breaks a rule.',
    ];
    for (const t of said) expect(internalReference(t), t).not.toBeNull();
    const plain = [
      "A CAPA can't close on 'operator error' alone, because nothing would stop the same defect on the next shift.",
      "Step 4 gives no torque value, only a click, so training alone can't fix it.",
      'Western Electric rule 1 fired on week 49.',
      'The detection rule fired on shift B.',
      'Update the work instructions at Station 32.',
      'Follow the fitting instructions on drawing DRW-L2-4471 rev C, note 6.',
    ];
    for (const t of plain) expect(internalReference(t), t).toBeNull();
  });

  it('rejects operator or human error without a systemic cause', () => {
    for (const systemicCause of ['', 'Operator error', 'The operator was careless on shift B', 'Human mistake, operator not paying attention']) {
      const r = checkProposal({ category: 'operator error', systemicCause }, CAPA);
      expect(r.error.code).toBe('SYSTEMIC_CAUSE_REQUIRED');
    }
  });

  it('rejects a cause that only blames a person, whatever the category', () => {
    expect(checkProposal({ category: 'METHOD', systemicCause: 'Carelessness on the night shift caused this' }, CAPA).error.code).toBe('BLAME_ONLY');
    expect(blameOnly('Step 4 relies on hearing the nutrunner click and has no torque reading check.')).toBe(false);
  });

  it('accepts a systemic cause, and operator error only when it names the system that let it happen', () => {
    expect(checkProposal({ category: 'METHOD', systemicCause: 'Step 4 of SOP-L2-S35 relies on the nutrunner click and has no torque check.' }, CAPA))
      .toEqual({ category: 'METHOD' });
    expect(checkProposal({ category: 'OPERATOR_ERROR', systemicCause: 'Shift B was never trained on SOP v4 step 4, so the torque check was skipped.' }, CAPA))
      .toEqual({ category: 'OPERATOR_ERROR' });
  });

  it('rejects text that names an operator', () => {
    const r = checkProposal({ category: 'TRAINING', systemicCause: 'OP-3525 was not trained on SOP-L2-S35 v4.' }, CAPA);
    expect(r.error.code).toBe('NAMES_A_PERSON');
  });

  it('after a reopen, rejects the cause already tried; operator error counts as training tried', () => {
    const reopened = { ...CAPA, reopenCount: 1, rootCauseCategory: 'OPERATOR_ERROR' };
    const train = checkProposal({ category: 'TRAINING', systemicCause: 'Shift B is only 57% trained on SOP-L2-S35 v4.' }, reopened);
    expect(train.error.code).toBe('CAUSE_ALREADY_TRIED');
    expect(train.error.tried).toContain('TRAINING');
    const history = [{ category: 'METHOD', systemicCause: 'Step 4 has no torque check after the click', round: 0, source: 'proposal' }];
    const again = checkProposal({ category: 'METHOD', systemicCause: 'Step 4 has no torque check after the nutrunner click' }, reopened, history);
    expect(again.error.code).toBe('CAUSE_ALREADY_TRIED');
    const other = checkProposal({ category: 'EQUIPMENT', systemicCause: 'The nutrunner on L2_S35 is out of calibration and stops short of torque.' }, reopened, history);
    expect(other).toEqual({ category: 'EQUIPMENT' });
    // A different METHOD cause (another step) is a new cause.
    expect(checkProposal({ category: 'METHOD', systemicCause: 'Step 2 lets bolts be hand-started crossed: add a thread check.' }, reopened, history)).toEqual({ category: 'METHOD' });
  });

  it('never proposes training alone twice', () => {
    const history = [{ category: 'TRAINING', systemicCause: 'Shift B not trained on SOP v4', round: 0, source: 'proposal' }];
    const r = checkProposal({ category: 'TRAINING', systemicCause: 'Retrain shift B on SOP v4 step 4 torque check' }, CAPA, history);
    expect(r.error.code).toBe('TRAINING_ALREADY_PROPOSED');
  });
});

// ---------- evidence ids ----------

describe('evidence ids', () => {
  it('parses every kind and flags the rest', () => {
    expect(parseEvidenceId('capa:CAPA-7:spike')).toMatchObject({ kind: 'capa', key: 'CAPA-7', part: 'spike' });
    expect(parseEvidenceId('training:CAPA-7:B')).toMatchObject({ kind: 'training', shift: 'B' });
    expect(parseEvidenceId('sop-step:98305:4')).toMatchObject({ kind: 'sop-step', pageId: '98305', stepNo: 4 });
    expect(parseEvidenceId('station-rate:L2_S35:2026-11-23:2026-12-07')).toMatchObject({ kind: 'station-rate', station: 'L2_S35' });
    expect(parseEvidenceId('capa:CAPA-7:guess').invalid).toBeTruthy();
    expect(parseEvidenceId('made-up:123').invalid).toMatch(/unknown kind/);
    expect(parseEvidenceList('capa:CAPA-7:spike, capa:CAPA-7:spike ; shifts:CAPA-7')).toHaveLength(2);
  });
});

// ---------- SOP page ----------

describe('SOP page reader', () => {
  it('reads the details and the step table of the fixture SOP', () => {
    const { details, steps } = readSop(fixtureSopStorage());
    expect(details).toMatchObject({ sopCode: 'SOP-L2-S35', station: 'L2_S35', version: 4 });
    expect(steps).toHaveLength(6);
    expect(steps[3]).toEqual({ stepNo: 4, instruction: 'Run the nutrunner on both bolts until it clicks.', keyPoint: 'Click heard on each bolt.', reason: 'Under-torqued hinge bolts loosen in the field.' });
    expect(sopCodeForStation('L2_S35')).toBe('SOP-L2-S35');
  });
});

// ---------- the agent fixture through the import and detection code ----------

async function loadFixture() {
  const db = withDetection(fakeDb());
  const f = buildAgentFixture(TODAY);
  const batchId = 'batch-1';
  for (const [i, file] of f.files.entries()) {
    const row = await importText(db, file, { batchId, id: i === 0 ? batchId : `imp-${i}`, today: TODAY });
    expect(row.status, `${file.fileName}: ${row.message} ${row.errors_json ?? ''}`).toBe('DONE');
  }
  const jira = fakeCapaJira();
  const run = await detectJob({ reason: 'import', importId: batchId }, {
    db, jira, loadConfig: async () => ({ projectKey: 'CAPA', issueTypeId: '10050', minExpected: 5, baselineWeeks: 8 }),
    saveRun: async () => {}, now: () => `${TODAY}T00:00:00Z`, asOf: async () => TODAY,
  });
  return { db, jira, run, f };
}

describe('agent fixture', () => {
  it('builds 12 weeks ending with the last full week', () => {
    expect(lastFullWeek('2026-12-14')).toBe('2026-12-07');
    expect(lastFullWeek('2026-12-20')).toBe('2026-12-14'); // a Sunday ends its week
    const f = buildAgentFixture(TODAY);
    expect(f.weeks).toHaveLength(12);
    expect(f.spikeWeeks).toEqual(['2026-11-30', '2026-12-07']);
    expect(f.files.map((x) => x.kind)).toEqual(['line', 'defects', 'roster', 'training']);
    expect(f.files.map((x) => x.text).join('')).not.toMatch(/name/i);
  });

  it('imports as one batch and detection opens exactly one CAPA: L2_S35 shift B on TORQUE_LOW', async () => {
    const { db, jira } = await loadFixture();
    expect([...db.t.imports.values()].every((i) => i.batch_id === 'batch-1')).toBe(true);
    expect(jira.issues.size).toBe(1);
    const [capa] = db.t.capas;
    expect(capa).toMatchObject({ stationCode: 'L2_S35', shift: 'B', defectCode: 'TORQUE_LOW', spikeStart: '2026-11-30' });
    expect(capa.x0 / capa.n0).toBeCloseTo(0.005, 4);
    const watch = [...db.t.signals.values()].filter((s) => s.stationId !== capa.stationId);
    expect(watch).toEqual([]);
  });

  it('gives shift B 4 of 7 trained on SOP-L2-S35 v4 (57%), shift A 10 of 10', async () => {
    const { db } = await loadFixture();
    const sid = db.t.stations.find((s) => s.code === 'L2_S35').id;
    const roster = new Map();
    for (const r of db.t.roster.values()) if (r.stationId === sid && r.active) roster.set(r.shift, [...(roster.get(r.shift) ?? []), r.operator]);
    const training = [...db.t.training.values()].filter((t) => t.sop === 'SOP-L2-S35').map((t) => ({ operatorId: t.operator, version: t.version, completedOn: t.completedOn }));
    const v = versionInForce({ approved: [], training, asOf: TODAY });
    expect(v.version).toBe(4);
    const cov = coverage({ roster, training, version: v.version, capaKey: 'CAPA-1' });
    expect(cov).toEqual([
      { shift: 'A', activeOperators: 10, trained: 10, notTrained: 0, unknown: 0, percentTrained: 100, evidenceId: 'training:CAPA-1:A' },
      { shift: 'B', activeOperators: 7, trained: 4, notTrained: 3, unknown: 0, percentTrained: 57, evidenceId: 'training:CAPA-1:B' },
    ]);
  });
});

// ---------- views ----------

describe('action results', () => {
  const stations = [{ id: 's35', code: 'L2_S35' }, { id: 's36', code: 'L2_S36' }];
  const now = [
    { stationId: 's35', shift: 'A', parts: 8000, defects: 60, weeks: 4 },
    { stationId: 's35', shift: 'B', parts: 8000, defects: 150, weeks: 4 },
    { stationId: 's36', shift: 'A', parts: 7200, defects: 32, weeks: 4 },
  ];
  const prev = [{ stationId: 's35', shift: 'A', parts: 32000, defects: 240, weeks: 16 }];
  const defects = [{ stationId: 's35', shift: 'B', code: 'TORQUE_LOW', defects: 130 }, { stationId: 's35', shift: 'A', code: 'MISSING_CLIP', defects: 20 }];

  it('ranks by plain failure rate and says so when there are no ML scores', () => {
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations, now, prev, defects, ml: [], asOf: TODAY });
    expect(r.method).toBe('FAILURE_RATE');
    expect(r.methodNote).toMatch(/No ML scores are loaded for line L2/);
    expect(r.ranked[0]).toMatchObject({ station: 'L2_S35', per100: 1.31, previous8WeeksPer100: 0.75, timesPrevious: 1.75, topDefect: { code: 'TORQUE_LOW', badParts: 130 } });
    expect(r.ranked[0].byShift[1]).toEqual({ shift: 'B', parts: 8000, badParts: 150, per100: 1.88 });
  });

  it('ranks by SHAP share with the model MCC when ML scores exist', () => {
    const ml = [{ stationId: 's36', shapShare: 0.4, modelMcc: 0.312, rowsScored: 1183747, trainedFrom: '2026-01-01', trainedTo: '2026-06-30' }];
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations, now, prev, defects, ml, asOf: TODAY });
    expect(r.method).toBe('ML_SHAP');
    expect(r.model).toEqual({ kind: 'LightGBM with SHAP', trainedOn: "this plant's part data", scores: "the demo factory's bundled scores", version: null, source: 'DEMO', mcc: 0.31, rowsScored: 1183747, trainedFrom: '2026-01-01', trainedTo: '2026-06-30' });
    expect(r.methodNote).toMatch(/MCC 0\.31/);
    expect(r.methodNote).toMatch(/where to look, not why/);
  });

  it('leaves out stations and signals with fewer than 5 bad parts expected, unless asked', () => {
    // L2_S40: 480 parts at a normal 0.75 per 100 -> 3.6 bad parts expected, so its 10 bad parts
    // (2.08 per 100, the highest rate) are WATCH, not something to lead with.
    const st = [...stations, { id: 's40', code: 'L2_S40' }];
    const nowLow = [...now, { stationId: 's40', shift: 'A', parts: 480, defects: 10, weeks: 4 }];
    const prevLow = [...prev, { stationId: 's40', shift: 'A', parts: 1920, defects: 14, weeks: 16 }];
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations: st, now: nowLow, prev: prevLow, defects, ml: [], asOf: TODAY });
    expect(r.ranked.map((x) => x.station)).toEqual(['L2_S35', 'L2_S36']);
    expect(r.lowVolume).toMatchObject({ count: 1, stations: ['L2_S40'] });
    expect(r.lowVolume.note).toMatch(/fewer than 5 bad parts expected/);
    const all = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations: st, now: nowLow, prev: prevLow, defects, ml: [], asOf: TODAY, includeLowVolume: true });
    expect(all.ranked[0]).toMatchObject({ station: 'L2_S40', per100: 2.08, expectedBadPartsAtNormalRate: 3.5, lowVolume: true });
    expect(all.lowVolume.stations[0]).toMatchObject({ station: 'L2_S40', parts: 480, badParts: 10 });
    // ML ranking leaves it out too, even with the top SHAP share.
    const ml = [{ stationId: 's40', shapShare: 0.6, modelMcc: 0.3, rowsScored: 1, trainedFrom: 'a', trainedTo: 'b' }, { stationId: 's35', shapShare: 0.3, modelMcc: 0.3, rowsScored: 1, trainedFrom: 'a', trainedTo: 'b' }];
    expect(rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations: st, now: nowLow, prev: prevLow, defects, ml, asOf: TODAY }).ranked.map((x) => x.station)).toEqual(['L2_S35']);

    const sig = (id, status, capaKey, code = 'L2_S35') => ({
      id, stationId: code, stationCode: code, shift: 'A', defectCode: 'TORQUE_LOW', seriesCode: '*', weekStart: `2026-12-0${id}`,
      rules: ['WE1'], rate: 0.02, baselineRate: 0.0075, status, capaKey, parts: 480, defects: 10,
    });
    const signals = [sig(7, 'CAPA', 'CAPA-7'), sig(1, 'WATCH', null, 'L2_S40')];
    const open = openSignals({ signals, capas: [CAPA], line: 'L2', asOf: TODAY });
    expect(open.signals.map((x) => x.station)).toEqual(['L2_S35']);
    expect(open.watchOnly.stations).toEqual(['L2_S40']);
    expect(openSignals({ signals, capas: [CAPA], line: 'L2', asOf: TODAY, includeWatch: true }).signals.map((x) => x.status)).toEqual(['CAPA', 'WATCH']);
  });

  it('reads lines and CAPA keys the way people write them, with the viewed issue as fallback', () => {
    expect(lineCode('Line 2')).toBe('L2');
    expect(lineCode('l2')).toBe('L2');
    expect(lineCode('Line two please')).toBeNull();
    expect(capaKeyFrom({ capaKey: 'capa-7' })).toBe('CAPA-7');
    expect(capaKeyFrom({ capaKey: 'the newest', context: { jira: { issueKey: 'CAPA-9' } } })).toBe('CAPA-9');
  });

  it('lists open signals, not ones whose CAPA is closed', () => {
    const sig = (id, status, capaKey) => ({
      id, stationId: 's35', stationCode: 'L2_S35', shift: 'B', defectCode: 'TORQUE_LOW', seriesCode: 'TORQUE_LOW', weekStart: `2026-12-0${id}`,
      rules: ['WE1'], rate: 0.029, baselineRate: 0.005, status, capaKey, parts: 2000, defects: 58,
    });
    const r = openSignals({ signals: [sig(7, 'CAPA', 'CAPA-7'), sig(1, 'ATTACHED', 'CAPA-2')], capas: [CAPA, { ...CAPA, issueKey: 'CAPA-2', stage: 'CLOSED' }], line: 'L2', asOf: TODAY });
    expect(r.count).toBe(1);
    expect(r.signals[0]).toMatchObject({ per100: 2.9, normalPer100: 0.5, timesNormal: 5.8, capaKey: 'CAPA-7', evidenceId: 'signal:7' });
  });

  it('gives the latest verdict, the next check and the simulated date', () => {
    const capa = { ...CAPA, effectiveDate: '2026-12-14', stage: 'VERIFY' };
    const verdicts = [{ id: 'v30', checkpoint: 30, asOf: '2027-01-13', effectiveDate: '2026-12-14', n1: 8000, x1: 30, p1: 30 / 8000, upper95: 0.0053, pValue: 0.9, verdict: 'HOLDING', simulated: true }];
    const r = verdictView({ capa, verdicts, cfg: { minExpected: 5, margin: 1.25, alpha: 0.05, alphaEarly: 0.01 }, asOf: '2027-01-13', simDate: '2027-01-13' });
    expect(r.latest).toMatchObject({ checkpointDay: 30, n1: 8000, x1: 30, p1Per100: 0.38, upper95Per100: 0.53, pValue: 0.9, verdict: 'HOLDING', simulated: true });
    expect(r.nextCheck).toEqual({ day: 60, date: '2027-02-12' });
    expect(r.simulatedDate).toBe('2027-01-13');
  });

  it('scores fixes that held by root-cause category', () => {
    const capas = [
      { ...CAPA, issueKey: 'CAPA-1', rootCauseCategory: 'OPERATOR_ERROR', outcome: null },
      { ...CAPA, issueKey: 'CAPA-2', rootCauseCategory: 'METHOD', outcome: 'FIXED' },
      { ...CAPA, issueKey: 'CAPA-3', rootCauseCategory: null, outcome: null, stage: 'UNDONE' },
    ];
    const r = scorecard({ capas, verdicts: [{ capaKey: 'CAPA-1', verdict: 'NOT_FIXED' }], proposalCats: new Map() });
    expect(r.total).toEqual({ capas: 2, provenFixed: 1, cameBack: 1, shareHeld: 0.5 });
    expect(r.byCategory.find((g) => g.category === 'OPERATOR_ERROR')).toMatchObject({ cameBack: 1, keysCameBack: ['CAPA-1'] });
  });

  it('writes a shift brief with counts only, in English and Hindi', () => {
    const c = {
      capaKey: 'CAPA-7', sopCode: 'SOP-L2-S35', stepNo: 4, status: 'DRAFT', where: 'Line 2 · Station 35', shift: 'B', spike: 2.75, normal: 0.5,
      times: '5.5×', spikeWeeks: '49–50', before: 'Run the nutrunner until it clicks.', after: 'Run the nutrunner until it clicks, then read the torque.',
      reason: 'Shift B torque low 5.5× normal.', coverage: [{ shift: 'B', activeOperators: 7, trained: 4 }],
    };
    const en = briefStorage(c, 'en');
    expect(en.title).toBe('Shift brief · CAPA-7 · SOP-L2-S35 step 4');
    expect(en.storage).toMatch(/waiting for approval/);
    expect(en.storage).not.toMatch(/OP-\d/);
    expect(briefStorage(c, 'hi').storage).toMatch(/शिफ्ट/);
    // No Hindi reason: the Hindi section shows the English one, labelled, never mixed in silently.
    expect(briefStorage(c, 'hi').storage).toMatch(/बदलाव का कारण \(English\): Shift B torque low 5.5× normal./);
    const hi = briefStorage({ ...c, reasonHi: 'शिफ्ट B में टॉर्क कम, सामान्य का 5.5×।' }, 'hi').storage;
    expect(hi).toMatch(/बदलाव का कारण: शिफ्ट B में टॉर्क कम/);
    expect(hi).not.toMatch(/\(English\)/);
    expect(briefStorage({ ...c, reasonHi: 'शिफ्ट B' }, 'en').storage).toMatch(/Reason for the change: Shift B torque low/);
  });
});

// ---------- action bodies ----------

function withCause(db) {
  db.proposals.push({ id: 'p1', capaKey: 'CAPA-7', round: 0, category: 'METHOD', systemicCause: 'Step 4 of SOP-L2-S35 v4 gives no torque value or check.' });
  return db;
}

function memDb(extra = {}) {
  const proposals = [];
  return {
    proposals,
    async getCapa(key) { return key === CAPA.issueKey ? { ...CAPA } : null; },
    async proposalsOf() { return proposals.map((p) => ({ ...p, source: 'proposal' })); },
    async insertProposal(p) { proposals.push(p); },
    async allSopChanges() { return []; },
    async loadCapas() { return [CAPA]; },
    async trainingOf() { return []; },
    async signalExists(id) { return id === 'abc123def'; },
    async verdictExists() { return false; },
    async proposalExists() { return false; },
    async activeRosterByShift() { return new Map([['B', ['OP-1', 'OP-2']]]); },
    async stationByCode() { return null; },
    async supersedeDrafts() {},
    async insertDraftSopChange(c) { this.draft = c; },
    ...extra,
  };
}

describe('actions', () => {
  it('reads the caller from the invocation context, never the payload, and turns a throw into an error object', async () => {
    let seen = null;
    const ok = action('t', async (_p, { accountId }) => { seen = accountId; return { x: 1 }; }, { notSetUp: async () => false });
    expect(await ok({ accountId: 'from-model' }, { principal: { accountId: 'acc-real' } })).toEqual({ ok: true, x: 1 });
    expect(seen).toBe('acc-real');
    const boom = action('t', async () => { throw new Error('db down'); }, { notSetUp: async () => false });
    expect(await boom({}, {})).toEqual({ ok: false, error: { code: 'ERROR', message: 'ClosedLoop could not complete t. Something went wrong while running t. Try again; if it keeps happening, open the Setup tab and run its checks.' } });
    const slow = action('t', () => new Promise(() => {}), { notSetUp: async () => false, budgetMs: 20 });
    expect((await slow({}, {})).error.code).toBe('TIMEOUT');
    expect((await action('t', async () => ({}), { notSetUp: async () => true })({}, {})).error.code).toBe('NOT_SET_UP');
  });

  it('propose-root-cause refuses "operator error" without a systemic cause and saves nothing', async () => {
    const db = memDb();
    const jira = { comments: [], async addComment(k, b) { this.comments.push(b); return true; } };
    const r = await proposeRootCauseBody({ capaKey: 'CAPA-7', category: 'operator error', systemicCause: 'Operator error', reasoning: 'they did it' }, { accountId: 'acc' }, db, jira);
    expect(r).toMatchObject({ ok: false, error: { code: 'SYSTEMIC_CAUSE_REQUIRED' } });
    expect(db.proposals).toHaveLength(0);
    expect(jira.comments).toHaveLength(0);
  });

  it('propose-root-cause saves a systemic cause as a proposal, with the caller from context', async () => {
    const db = memDb();
    const jira = { comments: [], async addComment(k, b) { this.comments.push(b); return true; } };
    const r = await proposeRootCauseBody({
      capaKey: 'CAPA-7', category: 'METHOD', systemicCause: 'Step 4 relies on the nutrunner click and has no torque check.', reasoning: 'Shift B 2.75 per 100 vs 0.50.',
    }, { accountId: 'acc-real' }, db, jira);
    expect(r).toMatchObject({ saved: true, status: 'PROPOSED', category: 'METHOD', commentedOnJira: true });
    expect(db.proposals[0]).toMatchObject({ proposedBy: 'acc-real', round: 0, capaKey: 'CAPA-7' });
  });

  it('propose-root-cause prefers METHOD to TRAINING when the defect\'s SOP step has no check, and says why', async () => {
    const steps = readSop(fixtureSopStorage()).steps;
    const check = stepCheck(steps, 'TORQUE_LOW');
    expect(check).toMatchObject({ step: { stepNo: 4, instruction: 'Run the nutrunner on both bolts until it clicks.' }, hasCheck: false });
    expect(check.reason).toMatch(/Step 4 gives no torque value or check/);
    expect(stepCheck(steps, 'QC_FAIL').step).toBeNull(); // no operation named: nothing concluded

    const db = memDb();
    const jira = { comments: [], async addComment(k, b) { this.comments.push(b); return true; } };
    const sop = async () => ({ sopCode: 'SOP-L2-S35', steps });
    const input = { capaKey: 'CAPA-7', category: 'TRAINING', systemicCause: 'Shift B is 4 of 7 trained on SOP-L2-S35 v4.', reasoning: 'Coverage 57% on shift B (training:CAPA-7:B).' };
    const r = await proposeRootCauseBody(input, { accountId: 'acc' }, db, jira, sop);
    expect(r).toMatchObject({ ok: false, error: { code: 'METHOD_FIRST', step: { stepNo: 4 } } });
    expect(r.error.message).toMatch(/^Step 4 of SOP-L2-S35 .*gives no torque value or check, so training alone can't fix it/);
    expect(db.proposals).toHaveLength(0);
    expect(jira.comments).toHaveLength(0);

    // Once step 4 has a check, training is a fair proposal again.
    const fixed = steps.map((x) => (x.stepNo === 4 ? { ...x, keyPoint: 'Torque reading 24 Nm, green on the controller.' } : x));
    const ok = await proposeRootCauseBody(input, { accountId: 'acc' }, db, jira, async () => ({ sopCode: 'SOP-L2-S35', steps: fixed }));
    expect(ok).toMatchObject({ saved: true, category: 'TRAINING', sopStepCheck: { hasCheck: true, step: { stepNo: 4 } } });
  });

  it('draft-sop-change refuses until a root cause is recorded (live 15 Dec: claimed, never saved)', async () => {
    const db = memDb();
    const confluence = { async findSopPage() { throw new Error('must not read the SOP'); } };
    const r = await draftSopChangeBody({ capaKey: 'CAPA-7', stepNo: 4, newText: 'Run the nutrunner until it clicks, then check the torque reading is green.', reason: 'Shift B torque low at 2.75 per 100.', evidenceIds: 'capa:CAPA-7:spike' },
      { accountId: 'a' }, { db, confluence, space: async () => ({ spaceId: '1', spaceKey: 'QMS' }), when: async () => ({ asOf: TODAY }) });
    expect(r).toMatchObject({ ok: false, error: { code: 'NO_ROOT_CAUSE' } });
    expect(r.error.message).toMatch(/propose-root-cause first/);
    expect(db.draft).toBeUndefined();
  });

  it('draft-sop-change rejects evidence ids that do not exist', async () => {
    const db = withCause(memDb());
    const confluence = {
      async findSopPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting' }; },
      async readPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting', spaceId: '1', version: 3, storage: fixtureSopStorage() }; },
    };
    const deps = { db, confluence, space: async () => ({ spaceId: '1', spaceKey: 'QMS' }), when: async () => ({ asOf: TODAY }) };
    const input = { capaKey: 'CAPA-7', stepNo: 4, newText: 'Run the nutrunner until it clicks, then check the torque reading is green.', reason: 'Shift B torque low at 2.75 per 100.' };
    const bad = await draftSopChangeBody({ ...input, evidenceIds: 'signal:abc123def, verdict:nonexistent1, capa:CAPA-7:spike, sop-step:98305:9' }, { accountId: 'a' }, deps);
    expect(bad).toMatchObject({ ok: false, error: { code: 'UNKNOWN_EVIDENCE' } });
    expect(bad.error.unknown.map((u) => u.id)).toEqual(['verdict:nonexistent1', 'sop-step:98305:9']);
    expect(db.draft).toBeUndefined();
    const good = await draftSopChangeBody({ ...input, evidenceIds: 'signal:abc123def, capa:CAPA-7:spike, training:CAPA-7:B, sop-step:98305:4' }, { accountId: 'a' }, deps);
    expect(good).toMatchObject({ saved: true, status: 'DRAFT', step: { stepNo: 4, before: { instruction: 'Run the nutrunner on both bolts until it clicks.' } } });
    expect(db.draft).toMatchObject({ baseVersion: 3, draftedBy: 'a', sopCode: 'SOP-L2-S35' });
  });

  it('draft-sop-change refuses a value with a unit that is not in the SOP or the evidence ("25 Nm ± 2 Nm")', async () => {
    const db = withCause(memDb());
    const confluence = {
      async findSopPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting' }; },
      async readPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting', spaceId: '1', version: 3, storage: fixtureSopStorage() }; },
    };
    const deps = { db, confluence, space: async () => ({ spaceId: '1', spaceKey: 'QMS' }), when: async () => ({ asOf: TODAY }) };
    const base = { capaKey: 'CAPA-7', stepNo: 4, reason: 'Shift B torque low at 2.75 per 100; step 4 has no check.', evidenceIds: 'capa:CAPA-7:spike, sop-step:98305:4' };

    const invented = await draftSopChangeBody({ ...base, newText: "Run the nutrunner on both bolts until it clicks and the green 'OK' light illuminates (Target: 25Nm ± 2Nm)." }, { accountId: 'a' }, deps);
    expect(invented).toMatchObject({ ok: false, error: { code: 'UNSOURCED_NUMBER', values: ['25Nm', '2Nm'] } });
    expect(invented.error.message).toMatch(/Refer to the part drawing or the spec instead/);
    expect(db.draft).toBeUndefined();
    const spaced = await draftSopChangeBody({ ...base, newText: 'Tighten both bolts to 25 ± 2 N·m and check the reading.' }, { accountId: 'a' }, deps);
    expect(spaced).toMatchObject({ ok: false, error: { code: 'UNSOURCED_NUMBER' } });

    // Referring to the drawing is fine, and so is a figure from the cited evidence (the spike rate).
    const ok = await draftSopChangeBody({ ...base, newText: 'Run the nutrunner on both bolts until the torque shown on the controller matches the part drawing.' }, { accountId: 'a' }, deps);
    expect(ok).toMatchObject({ saved: true, status: 'DRAFT' });
    const capa = await db.getCapa('CAPA-7');
    const spike = ((100 * capa.spikeX) / capa.spikeN).toFixed(2);
    const quoted = await draftSopChangeBody({ ...base, newText: `Check the torque on the controller for every part until the rate is back under ${spike}%.` }, { accountId: 'a' }, deps);
    expect(quoted).toMatchObject({ saved: true });
  });

  it('draft-sop-change: a quoted spec value names its full source (drawing, revision and note)', async () => {
    const db = withCause(memDb());
    const storage = sopPageStorage('L2_S32');
    const confluence = {
      async findSopPage() { return { id: '98305', title: 'SOP-L2-S32 Door hinge bolting' }; },
      async readPage() { return { id: '98305', title: 'SOP-L2-S32 Door hinge bolting', spaceId: '1', version: 4, storage }; },
    };
    const deps = { db, confluence, space: async () => ({ spaceId: '1', spaceKey: 'QMS' }), when: async () => ({ asOf: TODAY }) };
    const base = { capaKey: 'CAPA-7', stepNo: 4, reason: 'Shift B torque low at 2.75 per 100; step 4 has no torque value.', evidenceIds: 'capa:CAPA-7:spike, sop-step:98305:4, sop-spec:98305:1' };
    // The live 15 Dec draft: value right, source cut short.
    const short = await draftSopChangeBody({ ...base, newText: 'Run the nutrunner on both bolts until it clicks at the torque of 25 ± 2 N·m specified on drawing DRW-L2-4471.' }, { accountId: 'a' }, deps);
    expect(short).toMatchObject({ ok: false, error: { code: 'SPEC_SOURCE_INCOMPLETE' } });
    expect(short.error.message).toMatch(/"Drawing DRW-L2-4471 rev C, note 6"/);
    expect(db.draft).toBeUndefined();
    const full = await draftSopChangeBody({ ...base, newText: 'Run the nutrunner on both bolts to 25 ± 2 N·m (drawing DRW-L2-4471 rev C, note 6) and check the reading on the controller.' }, { accountId: 'a' }, deps);
    expect(full).toMatchObject({ saved: true, status: 'DRAFT' });
    expect(missingSpecSources('Tighten to the torque on the part drawing.', [{ row: 1, specification: '25 ± 2 N·m', source: 'Drawing DRW-L2-4471 rev C, note 6' }])).toEqual([]);
  });

  it('draft-sop-change keeps an optional Hindi reason, refuses one that is not Hindi or adds a number', async () => {
    const db = withCause(memDb());
    const confluence = {
      async findSopPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting' }; },
      async readPage() { return { id: '98305', title: 'SOP-L2-S35 Door hinge bolting', spaceId: '1', version: 3, storage: fixtureSopStorage() }; },
    };
    const deps = { db, confluence, space: async () => ({ spaceId: '1', spaceKey: 'QMS' }), when: async () => ({ asOf: TODAY }) };
    const base = { capaKey: 'CAPA-7', stepNo: 4, newText: 'Run the nutrunner until it clicks, then check the torque reading is green.', reason: 'Shift B torque low at 2.75 per 100; step 4 has no check.', evidenceIds: 'capa:CAPA-7:spike, sop-step:98305:4' };
    expect(await draftSopChangeBody({ ...base, reasonHi: 'Shift B torque low' }, { accountId: 'a' }, deps)).toMatchObject({ ok: false, error: { code: 'NOT_HINDI' } });
    expect(await draftSopChangeBody({ ...base, reasonHi: 'शिफ्ट B में टॉर्क कम: 100 में 3.5' }, { accountId: 'a' }, deps)).toMatchObject({ ok: false, error: { code: 'UNSOURCED_NUMBER', values: ['3.5'] } });
    const ok = await draftSopChangeBody({ ...base, reasonHi: 'शिफ्ट B में टॉर्क कम: 100 में 2.75; चरण 4 में कोई जाँच नहीं।' }, { accountId: 'a' }, deps);
    expect(ok).toMatchObject({ saved: true, reasonHi: 'शिफ्ट B में टॉर्क कम: 100 में 2.75; चरण 4 में कोई जाँच नहीं।' });
    expect(db.draft.reasonHi).toMatch(/^शिफ्ट/);
    const none = await draftSopChangeBody(base, { accountId: 'a' }, deps);
    expect(none).toMatchObject({ saved: true, reasonHi: null });
  });

  it('create-training-tasks refuses until the SOP change is approved', async () => {
    const db = memDb({ async allSopChanges() { return [{ capaKey: 'CAPA-7', status: 'DRAFT', stepNo: 4, sopCode: 'SOP-L2-S35' }]; } });
    const jira = { async createIssue() { throw new Error('must not be called'); } };
    const r = await createTrainingTasksBody({ capaKey: 'CAPA-7' }, {}, { db, jira });
    expect(r).toMatchObject({ ok: false, error: { code: 'SOP_CHANGE_NOT_APPROVED', draftStatus: 'DRAFT' } });
  });
});

describe('spec citation on the page as Confluence returns it (15 Dec live: entities)', () => {
  it('reads &plusmn; and &middot; and still asks for the full source', async () => {
    const { readSop } = await import('../src/confluence/sopTable.js');
    const storage = '<table><tbody><tr><th><p>Characteristic</p></th><th><p>Specification</p></th><th><p>Source</p></th></tr>'
      + '<tr><td><p>Hinge bolt torque</p></td><td><p>25 &plusmn; 2 N&middot;m</p></td><td><p>Drawing DRW-L2-4471 rev C, note 6</p></td></tr></tbody></table>';
    const { specs } = readSop(storage);
    expect(specs[0].specification).toBe('25 ± 2 N·m');
    const live = 'Run the nutrunner on both bolts until it clicks at the torque specified on the drawing (25 ± 2 N·m).';
    expect(missingSpecSources(live, specs)).toHaveLength(1);
    expect(missingSpecSources('Run the nutrunner to 25±2 N.m (drawing DRW-L2-4471, rev. C note 6).', specs)).toEqual([]);
  });
});
