import { describe, it, expect } from 'vitest';
import { verdict, VERDICTS } from '../src/engine/verdicts.js';

// Every case uses the same baseline: x0 = 40 defects in n0 = 2000 parts, so p0 = 0.02,
// margin x p0 = 1.25 x 0.02 = 0.025. Reference p-values are exact (Python fractions);
// Wilson bounds are worked out by hand with z = 1.96, z² = 3.8416.
const BASE = { x0: 40, n0: 2000 };

describe('verdict', () => {
  it('NOT_ENOUGH_DATA: x0=40, n0=2000, n1=100 (given)', () => {
    // expected = n1 x p0 = 100 x 0.02 = 2 < 5
    const r = verdict({ ...BASE, x1: 1, n1: 100, ps: 0.06, day: 30 });
    expect(r.verdict).toBe(VERDICTS.NOT_ENOUGH_DATA);
    expect(r.expectedDefects).toBeCloseTo(2, 12);
    // parts needed for 5 expected defects: 5 / 0.02 = 250; 250 - 100 = 150 more
    expect(r.moreParts).toBe(150);
  });

  it('NOT_FIXED: x1=40 in n1=1000 at day 30', () => {
    // expected = 1000 x 0.02 = 20 >= 5.
    // P(X >= 40 | 1000, 0.02) = 4.34e-5 exact. By hand, the Chernoff bound gives
    //   exp(-n D(0.04 || 0.02)), D = 0.04 ln 2 + 0.96 ln(0.96/0.98) = 0.027726 - 0.019794 = 0.007932,
    //   so p <= exp(-7.932) = 3.6e-4 < alphaEarly 0.01.
    const r = verdict({ ...BASE, x1: 40, n1: 1000, ps: 0.06, day: 30 });
    expect(r.verdict).toBe(VERDICTS.NOT_FIXED);
    expect(r.alphaUsed).toBe(0.01);
    expect(r.pValue).toBeLessThan(3.6e-4);
    expect(r.pValue / 4.33987589474642e-5).toBeCloseTo(1, 8);
  });

  it('INCONCLUSIVE (Wilson): x1=22 in n1=1000 at day 60', () => {
    // p-value: P(X >= 22) = 0.3554 exact (by hand: the median is 20, so P(X >= 20) >= 0.5, and
    //   P(X=20), P(X=21) are each below the peak pmf ~ 1/sqrt(2π·19.6) = 0.09, so p >= 0.32) > 0.01.
    // Wilson: centre = 0.022 + 0.0019208 = 0.0239208;
    //   margin = 1.96 sqrt(0.022·0.978/1000 + 3.8416/4e6) = 1.96 sqrt(2.24764e-5) = 0.0092922;
    //   upper = 0.0332130 / 1.0038416 = 0.033086 > 0.025.
    const r = verdict({ ...BASE, x1: 22, n1: 1000, ps: 0.06, day: 60 });
    expect(r.verdict).toBe(VERDICTS.INCONCLUSIVE);
    expect(r.pValue).toBeCloseTo(0.3554405187, 9);
    expect(r.upper95).toBeCloseTo(0.033086, 6);
  });

  it('INCONCLUSIVE (not below the spike): x1=1500 in n1=100000, ps=0.015', () => {
    // p1 = 0.015 below p0, so p-value ~ 1 (x1 far below the mean 2000).
    // Wilson: centre = 0.015 + 0.0000192 = 0.0150192;
    //   margin = 1.96 sqrt(0.015·0.985/1e5 + 3.8416/4e10) = 1.96 sqrt(1.47846e-7) = 0.00075364;
    //   upper = 0.0157728 / 1.0000384 = 0.015772 <= 0.025, so step 3 passes.
    // p1 = 0.015 >= ps = 0.015 → INCONCLUSIVE.
    const r = verdict({ ...BASE, x1: 1500, n1: 100000, ps: 0.015, day: 60 });
    expect(r.verdict).toBe(VERDICTS.INCONCLUSIVE);
    expect(r.upper95).toBeCloseTo(0.015772, 6);
  });

  it('HOLDING: x1=150 in n1=10000 at day 60', () => {
    // expected = 200. p-value P(X >= 150) = 0.99992 exact (150 is below the mean 200).
    // Wilson: centre = 0.015 + 0.00019208 = 0.01519208;
    //   margin = 1.96 sqrt(0.015·0.985/1e4 + 3.8416/4e8) = 1.96 sqrt(1.487104e-6) = 0.00239016;
    //   upper = 0.01758224 / 1.00038416 = 0.017575 <= 0.025; p1 = 0.015 < ps = 0.06; day < 90.
    const r = verdict({ ...BASE, x1: 150, n1: 10000, ps: 0.06, day: 60 });
    expect(r.verdict).toBe(VERDICTS.HOLDING);
    expect(r.upper95).toBeCloseTo(0.017575, 6);
    expect(r.p0).toBe(0.02);
    expect(r.p1).toBe(0.015);
  });

  it('FIXED: same numbers at day 90', () => {
    // Identical to HOLDING, but day >= 90.
    const r = verdict({ ...BASE, x1: 150, n1: 10000, ps: 0.06, day: 90 });
    expect(r.verdict).toBe(VERDICTS.FIXED);
    expect(r.alphaUsed).toBe(0.05);
  });

  it('alpha switches from 0.01 to 0.05 at day 90: x1=30 in n1=1000', () => {
    // P(X >= 30 | 1000, 0.02) = 0.0206965 exact: between 0.01 and 0.05.
    // Day 89: 0.0207 >= 0.01, not NOT_FIXED; Wilson upper of 30/1000 is above p1 = 0.03 > 0.025
    //   → INCONCLUSIVE.
    // Day 90: 0.0207 < 0.05 → NOT_FIXED.
    const early = verdict({ ...BASE, x1: 30, n1: 1000, ps: 0.06, day: 89 });
    expect(early.alphaUsed).toBe(0.01);
    expect(early.verdict).toBe(VERDICTS.INCONCLUSIVE);
    const late = verdict({ ...BASE, x1: 30, n1: 1000, ps: 0.06, day: 90 });
    expect(late.alphaUsed).toBe(0.05);
    expect(late.verdict).toBe(VERDICTS.NOT_FIXED);
    expect(late.pValue).toBeCloseTo(0.0206965187, 9);
  });

  it('a zero baseline cannot be verified statistically', () => {
    // p0 = 0 → expected = 0 < 5 whatever n1 is.
    const r = verdict({ x0: 0, n0: 2000, x1: 0, n1: 50000, ps: 0.01, day: 90 });
    expect(r.verdict).toBe(VERDICTS.NOT_ENOUGH_DATA);
    expect(r.moreParts).toBeNull();
  });

  it('settings override the defaults', () => {
    // minExpected 1: expected 2 >= 1, so x1=1 in 100 is tested. p1 = 0.01 < 0.02, p-value ~ 0.87,
    // upper(1,100) = 0.0545 > 0.025 → INCONCLUSIVE.
    const r = verdict({ ...BASE, x1: 1, n1: 100, ps: 0.06, day: 30, cfg: { minExpected: 1 } });
    expect(r.verdict).toBe(VERDICTS.INCONCLUSIVE);
  });

  it('rejects impossible input', () => {
    expect(() => verdict({ ...BASE, x1: 5, n1: 4, ps: 0.06, day: 30 })).toThrow();
    expect(() => verdict({ ...BASE, x1: -1, n1: 4, ps: 0.06, day: 30 })).toThrow();
  });
});
