import { describe, expect, it } from 'vitest';
import {
  addDays, checkpointsDue, daysBetween, decide, effectiveDateFor, evaluateCheckpoint, movedNotFixed,
  nextCheckpoint, sharedCredit, STAGES, verdictBasis, windowTotals,
} from '../src/engine/verification.js';
import { VERDICTS } from '../src/engine/verdicts.js';
import { buildM7Fixture, mondayOnOrAfter } from '../src/demo/m7Fixture.js';

const ops = (n, base = 100) => Array.from({ length: n }, (_, i) => `OP-${base + i}`);
const trained = (ids, on, version = 5, sop = 'SOP-1') => ids.map((operatorId) => ({ operatorId, sopCode: sop, version, completedOn: on }));
const change = { sopCode: 'SOP-1', newVersion: 5, publishedOn: '2026-12-01' };
const eInput = (over = {}) => ({
  sopChange: change, activeOperators: ops(10), training: [], stationCode: 'L2_S32', shift: 'B', asOf: '2026-12-20', ...over,
});

describe('dates', () => {
  it('adds days and counts days across month and year ends', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(daysBetween('2026-12-12', '2027-01-11')).toBe(30);
    expect(mondayOnOrAfter('2026-12-12')).toBe('2026-12-14');
    expect(mondayOnOrAfter('2026-12-14')).toBe('2026-12-14');
  });
});

describe('effectiveDateFor', () => {
  it('waits for an approved SOP change', () => {
    const r = effectiveDateFor(eInput({ sopChange: null }));
    expect(r.date).toBeNull();
    expect(r.reason).toMatch(/approved SOP change/);
  });

  it('waits when the SOP is published after the as-of date', () => {
    const r = effectiveDateFor(eInput({ sopChange: { ...change, publishedOn: '2026-12-25' } }));
    expect(r.date).toBeNull();
    expect(r.reason).toMatch(/after 2026-12-20/);
  });

  it('waits when there is no active roster', () => {
    const r = effectiveDateFor(eInput({ activeOperators: [] }));
    expect(r.date).toBeNull();
    expect(r.reason).toMatch(/No active operators/);
  });

  it('unknown training is not zero: 8 of 10 trained keeps E empty and says why', () => {
    const r = effectiveDateFor(eInput({ training: trained(ops(8), '2026-12-03') }));
    expect(r.date).toBeNull();
    expect(r.reason).toBe('L2_S32 shift B: 8 of 10 active operators trained on SOP-1 v5 by 2026-12-20; 90% = 9 needed. Operators without a training record count as not trained.');
  });

  it('E is the later of publication and the day 90% were trained', () => {
    const t = [...trained(ops(8), '2026-12-03'), ...trained(['OP-108'], '2026-12-09')];
    expect(effectiveDateFor(eInput({ training: t })).date).toBe('2026-12-09');
    const early = trained(ops(9), '2026-11-20');
    expect(effectiveDateFor(eInput({ training: early })).date).toBe('2026-12-01');
  });

  it('ignores older versions, other SOPs, inactive operators and training after the as-of date', () => {
    const t = [
      ...trained(ops(8), '2026-12-03'),
      ...trained(['OP-108'], '2026-12-03', 4), // previous version
      ...trained(['OP-109'], '2026-12-03', 5, 'SOP-2'), // other SOP
      ...trained(['OP-999'], '2026-12-03'), // not on the active roster
      ...trained(['OP-108'], '2026-12-28'), // after asOf
    ];
    const r = effectiveDateFor(eInput({ training: t }));
    expect(r.date).toBeNull();
    expect(r.detail.trained).toBe(8);
    // A later version also counts.
    expect(effectiveDateFor(eInput({ training: [...t, ...trained(['OP-109'], '2026-12-05', 6)] })).date).toBe('2026-12-05');
  });
});

describe('checkpoints', () => {
  it('lists the due checkpoints in order, skipping done ones', () => {
    expect(checkpointsDue('2026-12-12', '2026-12-11')).toEqual([]);
    expect(checkpointsDue(null, '2027-06-01')).toEqual([]);
    expect(checkpointsDue('2026-12-12', '2027-01-10')).toEqual([]);
    expect(checkpointsDue('2026-12-12', '2027-01-11')).toEqual([30]);
    expect(checkpointsDue('2026-12-12', '2027-03-12', [30])).toEqual([60, 90]);
    expect(checkpointsDue('2026-12-12', '2027-06-01', [30, 60, 90])).toEqual([120]);
  });

  it('gives the next checkpoint date', () => {
    expect(nextCheckpoint('2026-12-12', 30)).toEqual({ day: 60, date: '2027-02-10' });
    expect(nextCheckpoint('2026-12-12', 120)).toBeNull();
  });
});

describe('windows', () => {
  const rows = [
    { weekStart: '2026-12-07', parts: 1000, defects: 5 },
    { weekStart: '2026-12-14', parts: 0, defects: 0 }, // shutdown: skipped
    { weekStart: '2026-12-21', parts: 900, defects: 3 },
    { weekStart: '2026-12-28', parts: 800, defects: 9 },
  ];

  it('sums weeks with output inside the window', () => {
    expect(windowTotals(rows, '2026-12-08', '2026-12-27')).toEqual({ n: 900, x: 3, weeks: 1, first: '2026-12-21', last: '2026-12-21' });
    expect(windowTotals(rows, '2026-12-01', '2027-01-01').weeks).toBe(3);
  });

  const capa = { defectCode: 'TORQUE_LOW', n0: 8000, x0: 40, ps: 0.02, baselineStart: '2026-10-05', baselineEnd: '2026-11-23', spikeStart: '2026-11-30', spikeEnd: '2026-11-30' };
  const total = [
    ...Array.from({ length: 8 }, (_, i) => ({ weekStart: addDays('2026-10-05', 7 * i), parts: 1000, defects: 8 })),
    { weekStart: '2026-11-30', parts: 1000, defects: 30 },
    { weekStart: '2026-12-14', parts: 1000, defects: 6 },
    { weekStart: '2026-12-21', parts: 1000, defects: 7 },
  ];
  const code = [{ weekStart: '2026-12-14', parts: 1000, defects: 4 }, { weekStart: '2026-12-21', parts: 1000, defects: 5 }];

  it('uses the CAPA defect code when every post-fix week has a breakdown', () => {
    const b = verdictBasis({ capa, codeRows: code, totalRows: total, breakdownWeeks: new Set(['2026-12-14', '2026-12-21']), from: '2026-12-12', to: '2027-01-11' });
    expect(b).toMatchObject({ basis: 'code', n0: 8000, x0: 40, n1: 2000, x1: 9, missingWeeks: [] });
  });

  it('falls back to total defects in every window when a post-fix week has no breakdown, and lists it', () => {
    const b = verdictBasis({ capa, codeRows: code.slice(0, 1), totalRows: total, breakdownWeeks: new Set(['2026-12-14']), from: '2026-12-12', to: '2027-01-11' });
    expect(b).toMatchObject({ basis: 'total', n0: 8000, x0: 64, ps: 0.03, n1: 2000, x1: 13, missingWeeks: ['2026-12-21'] });
  });
});

describe('moved, not fixed and shared credit', () => {
  const series = (base, post) => [
    ...Array.from({ length: 8 }, (_, i) => ({ weekStart: addDays('2026-10-05', 7 * i), parts: 2000, defects: base })),
    ...Array.from({ length: 8 }, (_, i) => ({ weekStart: addDays('2026-12-14', 7 * i), parts: 2000, defects: post })),
  ];
  const args = { baselineStart: '2026-10-05', baselineEnd: '2026-11-23', from: '2026-12-12', to: '2027-02-10', alpha: 0.01, minExpected: 5 };

  it('flags a neighbour whose rate rose by the Not fixed rule', () => {
    const out = movedNotFixed({ ...args, neighbours: [{ label: 'L2_S33 shift B', rows: series(8, 16) }, { label: 'L2_S32 shift A', rows: series(8, 8) }] });
    expect(out.map((o) => o.label)).toEqual(['L2_S33 shift B']);
    expect(out[0].pValue).toBeLessThan(0.01);
  });

  it('skips neighbours with too little data', () => {
    expect(movedNotFixed({ ...args, neighbours: [{ label: 'x', rows: series(0, 3) }] })).toEqual([]);
  });

  it('gives shared credit to other CAPAs whose fix landed inside the window', () => {
    const others = [
      { issueKey: 'CAPA-2', effectiveDate: '2026-12-20', sopPublishedOn: null },
      { issueKey: 'CAPA-3', effectiveDate: null, sopPublishedOn: '2027-01-05' },
      { issueKey: 'CAPA-4', effectiveDate: '2026-11-01', sopPublishedOn: '2026-11-01' },
      { issueKey: 'CAPA-1', effectiveDate: '2026-12-20', sopPublishedOn: null },
    ];
    expect(sharedCredit({ issueKey: 'CAPA-1', from: '2026-12-12', to: '2027-01-11', others })).toEqual(['CAPA-2', 'CAPA-3']);
  });
});

describe('decide', () => {
  it('maps each verdict to a stage and action', () => {
    expect(decide({ verdict: VERDICTS.FIXED, checkpoint: 90 })).toMatchObject({ stage: STAGES.CLOSED, action: 'CLOSE_FIXED', stop: true });
    expect(decide({ verdict: VERDICTS.HOLDING, checkpoint: 30 })).toMatchObject({ stage: STAGES.VERIFY, action: 'NONE', stop: false });
    expect(decide({ verdict: VERDICTS.INCONCLUSIVE, checkpoint: 60 })).toMatchObject({ stage: STAGES.VERIFY, action: 'NONE' });
    expect(decide({ verdict: VERDICTS.NOT_ENOUGH_DATA, checkpoint: 90 })).toMatchObject({ stage: STAGES.WAIT, action: 'NONE', stop: false });
    expect(decide({ verdict: VERDICTS.INCONCLUSIVE, checkpoint: 120 })).toMatchObject({ stage: STAGES.ESCALATED, action: 'ESCALATE' });
  });

  it('reopens on the first Not fixed and escalates on the second reopen', () => {
    expect(decide({ verdict: VERDICTS.NOT_FIXED, checkpoint: 60, reopenCount: 0 })).toMatchObject({ stage: STAGES.INVESTIGATE, action: 'REOPEN', reopenCount: 1 });
    expect(decide({ verdict: VERDICTS.NOT_FIXED, checkpoint: 30, reopenCount: 1 })).toMatchObject({ stage: STAGES.ESCALATED, action: 'ESCALATE', reopenCount: 2 });
  });
});

describe('the M7 fixture gives the expected verdict at each checkpoint, on any day of the week', () => {
  const days = Array.from({ length: 7 }, (_, i) => addDays('2026-12-12', i));
  for (const today of days) {
    it(`today = ${today}`, () => {
      const f = buildM7Fixture(today);
      expect(f.lastPreWeek <= today).toBe(true);
      expect(f.firstPostWeek > today).toBe(true);
      for (const capa of f.capas) {
        const prod = f.production.filter((p) => p.stationCode === capa.stationCode);
        const totalRows = prod.map((p) => ({ weekStart: p.week, parts: p.parts, defects: p.defects }));
        const codeRows = f.defects.filter((d) => d.stationCode === capa.stationCode && d.defectCode === capa.defectCode)
          .map((d) => ({ weekStart: d.week, parts: prod.find((p) => p.week === d.week).parts, defects: d.defects }));
        const breakdownWeeks = new Set(f.defects.filter((d) => d.stationCode === capa.stationCode).map((d) => d.week));

        // The numbers recorded on the CAPA match its own rows.
        expect(windowTotals(codeRows, capa.baselineStart, capa.baselineEnd)).toMatchObject({ n: capa.n0, x: capa.x0, weeks: 8 });

        const activeOperators = f.roster.filter((r) => r.stationCode === capa.stationCode && r.active).map((r) => r.operator);
        const training = f.training.map((t) => ({ operatorId: t.operator, sopCode: t.sop, version: t.version, completedOn: t.completedOn }));
        const e = effectiveDateFor({ sopChange: capa.sopChange, activeOperators, training, stationCode: capa.stationCode, shift: capa.shift, asOf: today });
        expect(e.date).toBe(today);
        // The day before, training was not done: E unknown.
        expect(effectiveDateFor({ sopChange: { ...capa.sopChange, publishedOn: addDays(today, -3) }, activeOperators, training, stationCode: capa.stationCode, shift: capa.shift, asOf: addDays(today, -1) }).date).toBeNull();

        let reopenCount = 0;
        for (const [cp, want] of Object.entries(capa.expected)) {
          const r = evaluateCheckpoint({ capa, effective: e.date, checkpoint: Number(cp), codeRows, totalRows, breakdownWeeks });
          expect(r.basis.basis).toBe('code');
          expect(r.result.verdict, `${capa.stationCode} day ${cp}: ${r.result.reason}`).toBe(want);
          const d = decide({ verdict: r.result.verdict, checkpoint: Number(cp), reopenCount });
          reopenCount = d.reopenCount;
        }
        if (capa.stationCode === 'L9_S2') expect(reopenCount).toBe(1);
      }
    });
  }
});
