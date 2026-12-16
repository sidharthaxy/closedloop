import { describe, expect, it } from 'vitest';
import {
  blameNote, capaPanel, defectLabel, demoCards, demoSteps, headline, isoWeek, overview, per100, problemSentence, problemStage,
  rateChart, sliderOrigin, stationLabel, timesNormal, verdictBadge, verdictSentence,
} from '../src/lib/present.js';

const capa = (over = {}) => ({
  issueKey: 'CAPA-1', stationId: 's32', stationCode: 'L2_S32', defectCode: 'TORQUE_LOW', shift: 'B', stage: 'OPEN',
  baselineStart: '2026-10-05', baselineEnd: '2026-11-23', n0: 10000, x0: 280, spikeStart: '2026-11-30', spikeEnd: '2026-12-14',
  spikeN: 3600, spikeX: 302, ps: 302 / 3600, effectiveDate: null, reopenCount: 0, lastReopenOn: null, eReason: null,
  outcome: null, rootCauseCategory: null, escalated: false, ...over,
});
const verdict = (over = {}) => ({
  capaKey: 'CAPA-1', checkpoint: 30, effectiveDate: '2027-01-04', n1: 5000, x1: 120, p1: 0.024, upper95: 0.028, pValue: 0.9,
  verdict: 'HOLDING', simulated: true, ...over,
});
const CFG = { minExpected: 5, margin: 1.25, alpha: 0.05, alphaEarly: 0.01 };

describe('labels', () => {
  it('turns codes into words', () => {
    expect(stationLabel('L2_S32')).toBe('Line 2 · Station 32');
    expect(stationLabel('PRESS-7')).toBe('PRESS-7');
    expect(defectLabel('TORQUE_LOW')).toBe('Torque low');
    expect(defectLabel('QC_FAIL')).toBe('Failed QC');
    expect(defectLabel('*')).toBe('All defects');
  });
  it('numbers', () => {
    expect(isoWeek('2026-11-30')).toBe(49);
    expect(isoWeek('2027-01-04')).toBe(1);
    expect(isoWeek('2026-01-01')).toBe(1);
    expect(per100(0.028)).toBe('2.8');
    expect(per100(0.0042)).toBe('0.42');
    expect(per100(null)).toBeNull();
    expect(timesNormal(0.084, 0.028)).toBe('3×');
    expect(timesNormal(0.1344, 0.028)).toBe('4.8×');
  });
});

describe('problemStage', () => {
  it('walks the stages', () => {
    expect(problemStage(capa())).toBe('DETECTED');
    expect(problemStage(capa({ rootCauseCategory: 'TRAINING_GAP' }))).toBe('INVESTIGATING');
    expect(problemStage(capa(), [{ status: 'DRAFT' }])).toBe('INVESTIGATING');
    expect(problemStage(capa(), [], true)).toBe('INVESTIGATING'); // the agent proposed a cause
    expect(problemStage(capa(), [{ status: 'REJECTED' }])).toBe('INVESTIGATING');
    expect(problemStage(capa(), [{ status: 'APPROVED', publishedOn: '2026-12-14' }])).toBe('FIXING');
    expect(problemStage(capa({ effectiveDate: '2027-01-04' }))).toBe('PROVING');
    expect(problemStage(capa({ stage: 'CLOSED', outcome: 'FIXED' }))).toBe('CLOSED');
    expect(problemStage(capa({ stage: 'ESCALATED' }))).toBe('MANAGER');
    expect(problemStage(capa({ stage: 'UNDONE' }))).toBeNull();
  });
  it('a reopened CAPA with only its old SOP change is investigating again', () => {
    const reopened = capa({ reopenCount: 1, lastReopenOn: '2027-02-10', rootCauseCategory: 'OPERATOR_ERROR' });
    expect(problemStage(reopened, [{ status: 'APPROVED', publishedOn: '2026-12-20' }])).toBe('INVESTIGATING');
    expect(problemStage(reopened, [{ status: 'DRAFT', publishedOn: null }])).toBe('INVESTIGATING');
    expect(problemStage(reopened, [{ status: 'APPROVED', publishedOn: '2027-02-20' }])).toBe('FIXING');
  });
});

describe('sentences', () => {
  it('headline', () => {
    expect(headline(capa())).toEqual({
      title: 'Line 2 · Station 32 is making 3× more bad parts than normal',
      sub: 'Torque low · Shift B · since week 49',
    });
  });
  it('verdict sentences follow the checkpoint', () => {
    const c = capa({ effectiveDate: '2027-01-04' });
    expect(verdictSentence(capa(), null)).toMatch(/clock starts/);
    expect(verdictSentence(capa({ eReason: 'Shift B is 57% trained' }), null)).toBe('The clock has not started: Shift B is 57% trained');
    expect(verdictSentence(c, null)).toBe('No check yet. The first one is at day 30.');
    expect(verdictSentence(c, verdict())).toBe('Close to normal so far. Next check at day 60.');
    expect(verdictSentence(c, verdict({ verdict: 'INCONCLUSIVE', checkpoint: 60 }))).toBe('Not clearly back to normal. Checking again at day 90.');
    expect(verdictSentence(c, verdict({ verdict: 'NOT_FIXED', checkpoint: 60 }))).toBe('Still above normal at day 60. Reopened automatically for a new cause.');
    expect(verdictSentence(c, verdict({ verdict: 'FIXED', checkpoint: 90 }))).toBe('Bad parts back to normal at day 90. Closed.');
  });
  it('badges and blame', () => {
    expect(verdictBadge(undefined)).toEqual({ text: 'Waiting', appearance: 'default' });
    expect(verdictBadge('NOT_FIXED').appearance).toBe('removed');
    expect(blameNote(capa({ rootCauseCategory: 'OPERATOR_ERROR' }))).toBe('closed as “operator error”');
    expect(blameNote(capa({ rootCauseCategory: 'TRAINING_GAP' }))).toBeNull();
  });
});

describe('overview', () => {
  const capas = [
    capa(),
    capa({ issueKey: 'CAPA-2', stationCode: 'L1_S07', stage: 'CLOSED', outcome: 'FIXED', effectiveDate: '2026-06-01' }),
    capa({ issueKey: 'CAPA-3', stationCode: 'L1_S12', reopenCount: 1, lastReopenOn: '2026-09-01', rootCauseCategory: 'OPERATOR_ERROR', stage: 'OPEN' }),
    capa({ issueKey: 'CAPA-4', stage: 'UNDONE' }),
  ];
  const verdicts = [verdict({ capaKey: 'CAPA-3', verdict: 'NOT_FIXED', checkpoint: 60 }), verdict({ capaKey: 'CAPA-2', verdict: 'FIXED', checkpoint: 90 })];
  const view = overview({ capas, verdicts, sopChanges: [{ capaKey: 'CAPA-1', status: 'PENDING', stepNo: 4 }], asOf: '2026-12-12' });

  it('counts stages without undone CAPAs', () => {
    const counts = Object.fromEntries(view.stages.map((s) => [s.id, s.count]));
    // CAPA-1 has a change waiting for approval: still investigating until a person approves it (M6).
    expect(counts).toEqual({ DETECTED: 0, INVESTIGATING: 2, FIXING: 0, PROVING: 0, CLOSED: 1, MANAGER: 0 });
  });
  it('orders attention: reopened, then approvals', () => {
    expect(view.attention.map((a) => a.kind)).toEqual(['REOPENED', 'APPROVAL']);
    expect(view.attention[0].sub).toBe('It was closed as “operator error”. ClosedLoop reopened CAPA-3 at the day 60 check.');
    expect(view.attention[1].title).toBe('A change to SOP step 4 is ready for your review');
  });
  it('fixes that held, and who the failures blamed', () => {
    expect(view.fixes).toEqual({ held: 1, total: 2, failed: 1, note: 'The fix that failed blamed “operator error”.' });
  });
});

describe('rateChart', () => {
  it('marks weeks above the 3-sigma band and skips zero-output weeks', () => {
    const rows = [
      { weekStart: '2026-11-16', parts: 1200, defects: 34 },
      { weekStart: '2026-11-23', parts: 0, defects: 0 },
      { weekStart: '2026-11-30', parts: 1200, defects: 100 },
    ];
    const chart = rateChart(capa(), rows);
    expect(chart.points.map((p) => p.label)).toEqual(['Wk 47', 'Wk 49']);
    expect(chart.points.map((p) => p.outside)).toEqual([false, true]);
    expect(chart.points[0].upper).toBeCloseTo(0.028 + 3 * Math.sqrt((0.028 * 0.972) / 1200), 10);
  });
});

describe('demo', () => {
  it('steps are done from the data, the first open one is current', () => {
    const steps = demoSteps({ factory: null, capas: [capa()], verdicts: [], sopChanges: [] });
    expect(steps.map((s) => s.done)).toEqual([false, false, false, false, false, false]);
    expect(steps.findIndex((s) => s.current)).toBe(0);
  });
  it('steps follow the story CAPA the demo factory opened, not the past CAPAs', () => {
    const story = capa({ issueKey: 'CAPA-7' });
    const past = capa({ issueKey: 'CAPA-2', stage: 'CLOSED', outcome: 'FIXED', rootCauseCategory: 'METHOD' });
    const factory = { status: 'DONE', storyKey: 'CAPA-7' };
    const pastVerdict = verdict({ capaKey: 'CAPA-2' });
    const base = { factory, capas: [story, past], verdicts: [pastVerdict], sopChanges: [{ capaKey: 'CAPA-2', status: 'APPROVED' }] };
    expect(demoSteps(base).map((s) => s.done)).toEqual([true, true, false, false, false, false]);
    expect(demoSteps(base)[1].sub).toContain('CAPA-7');
    // An "operator error" proposal does not count; a systemic one does.
    expect(demoSteps({ ...base, proposals: [{ category: 'OPERATOR_ERROR' }] })[2].done).toBe(false);
    expect(demoSteps({ ...base, proposals: [{ category: 'METHOD' }] })[2].done).toBe(true);
    const later = {
      ...base,
      capas: [{ ...story, outcome: 'FIXED', stage: 'CLOSED' }, past],
      sopChanges: [...base.sopChanges, { capaKey: 'CAPA-7', status: 'APPROVED' }],
      verdicts: [pastVerdict, verdict({ capaKey: 'CAPA-7' })],
      proposals: [{ category: 'METHOD' }],
    };
    expect(demoSteps(later).map((s) => s.done)).toEqual([true, true, true, true, true, true]);
    expect(demoSteps({ ...base, factory: { status: 'RUNNING', storyKey: null } })[0].done).toBe(false);
  });
  it('cards leave out demo CAPAs proven and closed before today', () => {
    const d = { demo: true, batchId: 'b1' };
    const capas = [
      capa({ ...d, issueKey: 'CAPA-2', effectiveDate: '2026-06-01', stage: 'CLOSED', outcome: 'FIXED', closedOn: '2026-08-30' }),
      capa({ ...d, issueKey: 'CAPA-3', effectiveDate: '2026-12-14', stage: 'CLOSED', outcome: 'FIXED', closedOn: '2027-03-14' }),
    ];
    const v = new Map([['CAPA-2', verdict({ capaKey: 'CAPA-2', verdict: 'FIXED' })], ['CAPA-3', verdict({ capaKey: 'CAPA-3', verdict: 'FIXED' })]]);
    expect(demoCards(capas, v, '2026-12-14', { demoBatchId: 'b1' }).map((c) => c.key)).toEqual(['CAPA-3']);
    expect(demoCards(capas, v, null, { demoBatchId: 'b1' }).map((c) => c.key)).toEqual(['CAPA-2', 'CAPA-3']);
  });
  it('cards list the current demo batch and open real CAPAs, never an old closed fixture (M8: CAPA-2)', () => {
    const capas = [
      // The L9 fixture CAPA closed FIXED by an earlier slider run, on a simulated date after today.
      capa({ issueKey: 'CAPA-2', effectiveDate: '2026-09-01', stage: 'CLOSED', outcome: 'FIXED', closedOn: '2026-12-30' }),
      capa({ issueKey: 'CAPA-4', effectiveDate: '2026-11-02', stage: 'CLOSED_MANUAL' }),
      capa({ issueKey: 'CAPA-5', effectiveDate: '2026-12-01', stage: 'VERIFY' }), // real and open
      capa({ issueKey: 'CAPA-9', effectiveDate: '2026-12-01', stage: 'VERIFY', demo: true, batchId: 'old' }), // earlier demo batch
      capa({ issueKey: 'CAPA-28', effectiveDate: '2026-12-15', stage: 'VERIFY', demo: true, batchId: 'now' }),
      capa({ issueKey: 'CAPA-25', effectiveDate: '2026-10-01', stage: 'CLOSED_MANUAL', demo: true, batchId: 'now' }),
    ];
    const v = new Map(capas.map((c) => [c.issueKey, verdict({ capaKey: c.issueKey })]));
    expect(demoCards(capas, v, '2026-12-15', { demoBatchId: 'now' }).map((c) => c.key)).toEqual(['CAPA-25', 'CAPA-28', 'CAPA-5']);
    // No demo loaded (or removed): only open real CAPAs.
    expect(demoCards(capas, v, '2026-12-15').map((c) => c.key)).toEqual(['CAPA-5']);
  });
  it('cards show only CAPAs on a clock', () => {
    const capas = [capa(), capa({ issueKey: 'CAPA-2', effectiveDate: '2027-01-04', stage: 'VERIFY' })];
    const cards = demoCards(capas, new Map([['CAPA-2', verdict({ capaKey: 'CAPA-2' })]]));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ key: 'CAPA-2', badge: { text: 'Holding' }, text: 'Close to normal so far. Next check at day 60.' });
  });
  it('slider origin keeps the effective date of a clock a reopen stopped', () => {
    const capas = [capa({ effectiveDate: null, reopenCount: 1 })];
    expect(sliderOrigin(capas, [verdict({ effectiveDate: '2027-01-04' })], '2026-12-12')).toBe('2027-01-04');
    expect(sliderOrigin(capas, [], '2026-12-12')).toBe('2026-12-12');
  });
});

describe('capaPanel', () => {
  it('shows the three numbers, the checks of the current clock and the statistics', () => {
    const c = capa({ effectiveDate: '2027-01-04', stage: 'VERIFY' });
    const view = capaPanel({
      capa: c, cfg: CFG, rules: ['1 point above 3σ'],
      verdicts: [verdict({ effectiveDate: '2026-01-01', checkpoint: 30, verdict: 'NOT_FIXED' }), verdict()],
      sopChanges: [{ capaKey: 'CAPA-1', status: 'APPROVED', stepNo: 4, sopCode: 'SOP-TQ', newVersion: 5, publishedOn: '2026-12-20', pageId: 'fixture', afterText: 'x', reason: 'y' }],
      coverage: [{ shift: 'A', active: 10, trained: 10 }, { shift: 'B', active: 7, trained: 4 }],
    });
    expect(view.stage).toBe('PROVING');
    expect(view.numbers.normal.value).toBe('2.8');
    expect(view.numbers.spike.sub).toBe('Weeks 49 to 51');
    expect(view.numbers.after).toEqual({ value: '2.4', sub: 'Day 30 check' });
    expect(view.proof.days.map((d) => d.badge.text)).toEqual(['Holding', 'Waiting', 'Waiting']);
    expect(view.proof.days[1].text).toBe('On 5 Mar 2027');
    expect(view.cause.ownShift).toMatchObject({ shift: 'B', pct: 57 });
    expect(view.change.pageId).toBeNull();
    expect(capaPanel({ capa: capa({ rootCauseCategory: 'TRAINING_GAP' }), cfg: CFG, verdicts: [], sopChanges: [], coverage: [] }).cause.proposedBy)
      .toBe('Cause recorded as “training gap”');
    const reopened = capaPanel({ capa: capa({ reopenCount: 1, lastReopenOn: '2027-03-05' }), cfg: CFG, verdicts: [], coverage: [],
      sopChanges: [{ status: 'APPROVED', stepNo: 2, publishedOn: '2026-12-12', afterText: 'x' }] });
    expect(reopened.change.failed).toBe(true);
    // CAPA-97's case: reopened with its old, failed change on screen; the cause can still be recorded on the panel.
    expect(reopened.canInvestigate).toBe(true);
    const drafted = capaPanel({ capa: capa({ reopenCount: 1, lastReopenOn: '2027-03-05' }), cfg: CFG, verdicts: [], coverage: [],
      sopChanges: [{ status: 'APPROVED', stepNo: 2, publishedOn: '2026-12-12', afterText: 'x' }, { status: 'DRAFT', stepNo: 4, afterText: 'y' }] });
    expect(drafted.canInvestigate).toBe(false);
    expect(view.stats[0]).toBe('Normal: 280 bad of 10,000 parts (weeks 41 to 48, zero-output weeks skipped)');
    expect(view.stats.some((s) => s.startsWith('Day 30 (simulated): 120 bad of 5,000 parts = 2.4 per 100'))).toBe(true);
  });

  it('waits quietly for the effective date after the shift reaches 90%, and flags tasks without a supervisor', () => {
    const approved = {
      capaKey: 'CAPA-1', status: 'APPROVED', stepNo: 4, sopCode: 'SOP-TQ', newVersion: 5, publishedOn: '2026-12-20', afterText: 'x', reason: 'y',
      followUp: { tasks: [
        { shift: 'A', key: 'CAPA-7', operators: 10, assignee: null, note: 'No supervisor set for L2 shift A (Setup tab).' }, // saved before the flag existed
        { shift: 'B', key: 'CAPA-8', operators: 7, assignee: 'Shift B Lead', noSupervisor: false, note: null },
      ] },
    };
    const panel = (c, trainedB) => capaPanel({ capa: c, cfg: CFG, verdicts: [], sopChanges: [approved], coverage: [{ shift: 'A', active: 10, trained: 0 }, { shift: 'B', active: 7, trained: trainedB }], coverageOf: { sopCode: 'SOP-TQ', version: 5, isNew: true } });
    const waiting = panel(capa({ shift: 'B', effectiveDate: null }), 7);
    expect(waiting.waitingFor).toBe('effectiveDate');
    expect(waiting.cause.training.clock).toMatchObject({ started: false, waiting: true });
    expect(waiting.cause.training.clock.text).not.toMatch(/refresh/i);
    expect(waiting.change.tasks).toEqual([
      { key: 'CAPA-7', shift: 'A', operators: 10, assignee: null, noSupervisor: true, note: null },
      { key: 'CAPA-8', shift: 'B', operators: 7, assignee: 'Shift B Lead', noSupervisor: false, note: null },
    ]);
    const started = panel(capa({ shift: 'B', effectiveDate: '2026-12-20' }), 7);
    expect(started.waitingFor).toBeNull();
    expect(started.cause.training.clock).toMatchObject({ started: true });
    expect(panel(capa({ shift: 'B', effectiveDate: null }), 3).waitingFor).toBeNull(); // not at 90% yet: nothing to wait for
  });
});

describe('problemSentence: the latest event on the Problems row and Demo card', () => {
  const notFixed = { verdict: 'NOT_FIXED', checkpoint: 60, asOf: '2027-02-14', effectiveDate: '2026-12-16' };
  const reopened = (over = {}) => capa({ issueKey: 'CAPA-97', reopenCount: 1, lastReopenOn: '2027-02-14', effectiveDate: null, rootCauseCategory: 'METHOD', ...over });
  const oldFix = { capaKey: 'CAPA-97', status: 'APPROVED', publishedOn: '2026-12-16', draftedAt: '2026-12-16 09:00:00' };

  it('says the reopen while nothing has happened since', () => {
    const c = reopened();
    expect(problemSentence(c, notFixed, problemStage(c, [oldFix]), [oldFix])).toBe('Still above normal at day 60. Reopened automatically for a new cause.');
  });

  it('CAPA-97: a new SOP change approved after the reopen shows that, not the reopen', () => {
    const c = reopened();
    const changes = [oldFix, { capaKey: 'CAPA-97', status: 'APPROVED', publishedOn: '2027-02-15', draftedAt: '2027-02-15 10:00:00' }];
    const stage = problemStage(c, changes);
    expect(stage).toBe('FIXING');
    expect(problemSentence(c, notFixed, stage, changes)).toBe('SOP change approved after reopening. Training under way.');
  });

  it('a new draft after the reopen waits for approval', () => {
    const c = reopened();
    const changes = [oldFix, { capaKey: 'CAPA-97', status: 'DRAFT', draftedAt: '2027-02-15 10:00:00' }];
    expect(problemSentence(c, notFixed, problemStage(c, changes), changes)).toBe('New SOP change drafted after reopening. Waiting for approval.');
  });

  it('leaves CAPAs that were not reopened, new clocks and second reopens to the verdict sentence', () => {
    const fixed = { verdict: 'FIXED', checkpoint: 90, asOf: '2027-03-16', effectiveDate: '2026-12-16' };
    expect(problemSentence(capa({ effectiveDate: '2026-12-16' }), fixed, 'CLOSED', [])).toBe('Bad parts back to normal at day 90. Closed.');
    const live = reopened({ effectiveDate: '2027-02-20' });
    expect(problemSentence(live, null, 'PROVING', [])).toBe('No check yet. The first one is at day 30.');
    const twice = reopened({ reopenCount: 2, escalated: true });
    expect(problemSentence(twice, notFixed, 'MANAGER', [])).toBe('Still above normal at day 60, a second time. A manager decides.');
  });

  it('the Demo card uses the same line', () => {
    const c = reopened({ demo: true, batchId: 'b1' });
    const changes = [oldFix, { capaKey: 'CAPA-97', status: 'APPROVED', publishedOn: '2027-02-15', draftedAt: '2027-02-15 10:00:00' }];
    const [card] = demoCards([c], new Map([['CAPA-97', notFixed]]), null, { demoBatchId: 'b1', sopChanges: changes });
    expect(card.text).toBe('SOP change approved after reopening. Training under way.');
  });
});
