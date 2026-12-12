import { describe, it, expect } from 'vitest';
import { detectSignals, selectBaseline, RULES } from '../src/engine/detection.js';

// Shared setup: p0 = 0.02 and 1000 parts per week, so
//   sigma = sqrt(0.02 x 0.98 / 1000) = 0.0044272
//   centre = 0.02           → more than 20 defects is above centre
//   2σ limit = 0.0288544    → 29 or more defects is above 2σ
//   3σ limit = 0.0332816    → 34 or more defects is above 3σ
//   expected defects per week = 1000 x 0.02 = 20 >= 5, so signals are CAPA, not WATCH.
const P0 = 0.02;
const week = (i) => {
  const d = new Date(Date.UTC(2026, 0, 5 + 7 * i)); // Mondays from 2026-01-05
  return d.toISOString().slice(0, 10);
};
const series = (defects, parts = 1000) =>
  defects.map((x, i) => ({ weekStart: week(i), parts: Array.isArray(parts) ? parts[i] : parts, defects: x }));

describe('detectSignals', () => {
  it('rule 1: one week beyond 3σ', () => {
    // 40 defects → 0.040 > 0.0333. The 20s sit on the centre line (not above).
    const s = detectSignals(series([20, 20, 20, 20, 20, 40]), { p0: P0 });
    expect(s).toHaveLength(1);
    expect(s[0].weekStart).toBe(week(5));
    expect(s[0].rule).toBe(RULES.WE1);
    expect(s[0].status).toBe('CAPA');
  });

  it('rule 2: 2 of 3 weeks beyond 2σ on the high side', () => {
    // 30 defects → 0.030: above 2σ (0.0289), below 3σ (0.0333).
    // Week 3: window [20, 20, 30] has one point above 2σ → nothing.
    // Week 5: window [30, 20, 30] has two → WE2. No 3σ point, and no 8-week run.
    const s = detectSignals(series([20, 20, 20, 30, 20, 30]), { p0: P0 });
    expect(s).toHaveLength(1);
    expect(s[0].weekStart).toBe(week(5));
    expect(s[0].rules).toEqual([RULES.WE2]);
  });

  it('rule 2 counts the high side only', () => {
    // 5 defects → 0.005 is below the lower 2σ limit (0.0111) but on the low side: no signal.
    const s = detectSignals(series([20, 5, 5, 20]), { p0: P0 });
    expect(s).toHaveLength(0);
  });

  it('rule 3: 8 weeks in a row above the centre line', () => {
    // 22 defects → 0.022 > 0.02 but below 2σ. Three weeks at centre, then eight at 22:
    // the 8th consecutive point (index 10) fires, earlier ones do not.
    const s = detectSignals(series([20, 20, 20, 22, 22, 22, 22, 22, 22, 22, 22]), { p0: P0 });
    expect(s).toHaveLength(1);
    expect(s[0].weekStart).toBe(week(10));
    expect(s[0].rules).toEqual([RULES.WE3]);
  });

  it('a zero-output week is skipped, not treated as a point', () => {
    // Same as rule 3, but a shutdown week (parts 0) sits in the middle of the run.
    // It is dropped: the run is still 8 points long, so WE3 fires on the last week (index 11),
    // and the shutdown week itself never appears as a signal or breaks the run.
    const defects = [20, 20, 20, 22, 22, 22, 22, 0, 22, 22, 22, 22];
    const parts = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 0, 1000, 1000, 1000, 1000];
    const s = detectSignals(series(defects, parts), { p0: P0 });
    expect(s).toHaveLength(1);
    expect(s[0].weekStart).toBe(week(11));
    expect(s.find((x) => x.weekStart === week(7))).toBeUndefined();
  });

  it('expected defects below 5 → WATCH, not CAPA', () => {
    // 100 parts: sigma = sqrt(0.0196/100) = 0.014; 3σ limit = 0.062. 10 defects → 0.10 > 0.062,
    // so WE1 fires, but expected = 100 x 0.02 = 2 < 5 → WATCH.
    const s = detectSignals([{ weekStart: week(0), parts: 100, defects: 10 }], { p0: P0 });
    expect(s).toHaveLength(1);
    expect(s[0].rule).toBe(RULES.WE1);
    expect(s[0].expectedDefects).toBeCloseTo(2, 12);
    expect(s[0].status).toBe('WATCH');
  });

  it('`from` limits reported weeks but earlier weeks still count', () => {
    // Rule 2 window [30, 20, 30] ends at week 5; reporting from week 5 keeps it.
    const s = detectSignals(series([20, 20, 20, 30, 20, 30]), { p0: P0, from: week(5) });
    expect(s.map((x) => x.weekStart)).toEqual([week(5)]);
  });

  it('rejects impossible rows', () => {
    expect(() => detectSignals([{ weekStart: week(0), parts: 10, defects: 11 }], { p0: P0 })).toThrow();
  });
});

describe('selectBaseline', () => {
  it('takes the last 8 weeks with output before the spike, skipping zero weeks and exclusions', () => {
    // 12 weeks of 1000 parts; week 9 is a shutdown (parts 0); weeks 2-3 are another CAPA's window.
    // Spike starts at week 11, so eligible weeks are 0,1,4,5,6,7,8,10 → exactly 8.
    const rows = series(
      [10, 10, 99, 99, 20, 20, 20, 20, 20, 0, 20, 50],
      [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 0, 1000, 1000],
    );
    const b = selectBaseline(rows, { endBefore: week(11), exclude: [{ start: week(2), end: week(3) }] });
    expect(b.weeksUsed).toBe(8);
    expect(b.start).toBe(week(0));
    expect(b.end).toBe(week(10));
    // n0 = 8 x 1000 = 8000; x0 = 10 + 10 + 6 x 20 = 140; p0 = 140 / 8000 = 0.0175
    expect(b.n0).toBe(8000);
    expect(b.x0).toBe(140);
    expect(b.p0).toBeCloseTo(0.0175, 12);
  });

  it('returns a null rate when there is no output', () => {
    const b = selectBaseline([], { endBefore: week(5) });
    expect(b.p0).toBeNull();
    expect(b.weeksUsed).toBe(0);
  });
});
