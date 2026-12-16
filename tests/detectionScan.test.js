import { describe, expect, it } from 'vitest';
import {
  TOTAL, UNCODED, buildSeries, capaNumbers, detectStation, drivingCode, planActions, scanSeries,
} from '../src/engine/detection.js';
import { pct } from '../src/jira/capaText.js';

const week = (i) => new Date(Date.UTC(2026, 0, 5 + 7 * i)).toISOString().slice(0, 10);
const rows = (defects, parts = 1000) => defects.map((d, i) => ({ weekStart: week(i), parts: Array.isArray(parts) ? parts[i] : parts, defects: d }));

describe('buildSeries', () => {
  it('makes a total and one series per code, with the rest of the defects as QC_FAIL', () => {
    const production = [
      { week: week(0), shift: 'A', parts: 100, defects: 10 },
      { week: week(1), shift: 'A', parts: 100, defects: 4 },
    ];
    const defects = [
      { week: week(0), shift: 'A', defectCode: 'X', defects: 6 },
      { week: week(1), shift: 'A', defectCode: 'Y', defects: 4 },
    ];
    const s = buildSeries(production, defects);
    expect(s.map((x) => x.code)).toEqual([TOTAL, UNCODED, 'X', 'Y']);
    const get = (c) => s.find((x) => x.code === c).rows.map((r) => r.defects);
    expect(get(TOTAL)).toEqual([10, 4]);
    expect(get('X')).toEqual([6, 0]); // 0 in the week without code X
    expect(get('Y')).toEqual([0, 4]);
    expect(get(UNCODED)).toEqual([4, 0]); // 10 - 6 not broken down
  });

  it('a station without a breakdown has QC_FAIL equal to its total', () => {
    const s = buildSeries([{ week: week(0), shift: 'B', parts: 50, defects: 3 }], []);
    expect(s.map((x) => [x.shift, x.code, x.rows[0].defects])).toEqual([['B', TOTAL, 3], ['B', UNCODED, 3]]);
  });
});

describe('scanSeries', () => {
  // p0 = 0.02 at 1,000 parts: 3σ limit 3.33%, so 40 defects is a WE1 point.
  it('keeps the baseline from before the spike while the spike goes on', () => {
    const r = rows([20, 20, 20, 20, 20, 20, 20, 20, 40, 40]);
    const s = scanSeries(r);
    expect(s.map((x) => x.weekStart)).toEqual([week(8), week(9)]);
    expect(s[1].spikeStart).toBe(week(8));
    expect(s[1].baseline).toMatchObject({ start: week(0), end: week(7), p0: 0.02 });
  });

  it('leaves weeks that signalled out of later baselines', () => {
    // Spike at week 8, normal week 9, then week 10 is compared with weeks 2..7 and 9 (not 8).
    const r = rows([20, 20, 20, 20, 20, 20, 20, 20, 60, 20, 40]);
    const s = scanSeries(r);
    const last = s.find((x) => x.weekStart === week(10));
    expect(last.spikeStart).toBe(week(10));
    expect(last.baseline.x0).toBe(160);
    expect(last.baseline.end).toBe(week(9));
  });

  it('skips zero-output weeks in the baseline and the rules', () => {
    const r = rows([20, 20, 0, 20, 20, 20, 40], [1000, 1000, 0, 1000, 1000, 1000, 1000]);
    const s = scanSeries(r);
    expect(s).toHaveLength(1);
    expect(s[0].baseline.weeksUsed).toBe(5);
  });

  it('stays off until there are enough baseline weeks', () => {
    expect(scanSeries(rows([20, 20, 20, 60]))).toHaveLength(0);
    expect(scanSeries(rows([20, 20, 20, 20, 60]))).toHaveLength(1);
  });

  it('reports only weeks on or after reportFrom, but still uses earlier weeks for the rules', () => {
    const r = rows([20, 20, 20, 20, 20, 20, 20, 20, 40, 40]);
    expect(scanSeries(r, { reportFrom: week(9) }).map((x) => x.weekStart)).toEqual([week(9)]);
  });
});

describe('detectStation', () => {
  const production = Array.from({ length: 10 }, (_, i) => ({ week: week(i), shift: 'A', parts: 1000, defects: i === 9 ? 70 : 30 }));
  const defects = Array.from({ length: 10 }, (_, i) => [
    { week: week(i), shift: 'A', defectCode: 'X', defects: i === 9 ? 50 : 10 },
    { week: week(i), shift: 'A', defectCode: 'Y', defects: 20 },
  ]).flat();

  it('reports the latest week on a first scan and the weeks after scannedThrough later', () => {
    const series = buildSeries(production, defects);
    const first = detectStation(series);
    expect(first.reportFrom).toBe(week(9));
    expect(first.signals.map((s) => [s.seriesCode, s.defectCode, s.status])).toEqual([[TOTAL, 'X', 'CAPA'], ['X', 'X', 'CAPA']]);
    expect(detectStation(series, { scannedThrough: week(9) }).signals).toEqual([]);
  });

  it('gives a total-rate signal the CAPA numbers of the code that drove it', () => {
    const [total] = detectStation(buildSeries(production, defects)).signals;
    expect(total.capa).toMatchObject({ n0: 8000, x0: 80, spikeN: 1000, spikeX: 50 });
  });
});

describe('drivingCode', () => {
  it('picks the code with the most defects above its own baseline, not the biggest code', () => {
    const codeSeries = [
      { code: 'BIG', rows: rows([50, 50, 50, 50, 55]) }, // +5 over its baseline
      { code: 'SMALL', rows: rows([2, 2, 2, 2, 20]) }, // +18
    ];
    expect(drivingCode(codeSeries, { weekStart: week(4), endBefore: week(4) })).toBe('SMALL');
    expect(drivingCode([], { weekStart: week(4), endBefore: week(4) })).toBe(UNCODED);
  });
});

describe('capaNumbers', () => {
  it('sums the spike window over weeks with output only', () => {
    const r = rows([10, 10, 10, 10, 30, 0, 30], [1000, 1000, 1000, 1000, 1000, 0, 1000]);
    const n = capaNumbers(r, { spikeStart: week(4), weekStart: week(6) });
    expect(n).toMatchObject({ n0: 4000, x0: 40, spikeN: 2000, spikeX: 60, spikeWeeks: 2, spikeEnd: week(6) });
    expect(n.ps).toBeCloseTo(0.03, 12);
  });
});

describe('planActions', () => {
  const sig = (id, over) => ({ id, weekStart: week(9), status: 'CAPA', seriesCode: 'X', defectCode: 'X', shift: 'A', rate: 0.05, baseline: { p0: 0.01 }, ...over });

  it('opens one CAPA per defect code and attaches the other signals of the run to it', () => {
    const a = planActions([sig('t', { seriesCode: TOTAL }), sig('x'), sig('w', { status: 'WATCH', defectCode: 'Z', seriesCode: 'Z' })], new Map());
    expect(a.map((x) => [x.type, x.signal.id, x.openerId ?? null])).toEqual([['create', 'x', null], ['attach', 't', 'x'], ['watch', 'w', null]]);
  });

  it('attaches to an open CAPA with the same defect code instead of opening a duplicate', () => {
    const a = planActions([sig('x'), sig('y', { defectCode: 'Y', seriesCode: 'Y' })], new Map([['X', 'CAPA-7']]));
    expect(a.map((x) => [x.type, x.signal.id, x.capaKey ?? null])).toEqual([['attach', 'x', 'CAPA-7'], ['create', 'y', null]]);
  });
});

describe('pct', () => {
  it('says per 100 parts, as every screen does (two decimals under 1)', () => {
    expect(pct(80 / 15600)).toBe('0.51 per 100 parts');
    expect(pct(48 / 1950)).toBe('2.5 per 100 parts');
    expect(pct(null)).toBe('–');
  });
});
