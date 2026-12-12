import { describe, it, expect } from 'vitest';
import { logFactorial, binomUpperTail, wilsonUpper, pChartLimits } from '../src/engine/stats.js';

describe('logFactorial', () => {
  it('matches exact values', () => {
    expect(logFactorial(0)).toBe(0);
    expect(logFactorial(1)).toBe(0);
    // 10! = 3628800
    expect(logFactorial(10)).toBeCloseTo(Math.log(3628800), 12);
  });

  it('table and Lanczos agree at the boundary', () => {
    // ln(1024!) = ln(1023!) + ln(1024); 1023 comes from the table, 1024 from Lanczos.
    expect(logFactorial(1024) - logFactorial(1023)).toBeCloseTo(Math.log(1024), 9);
  });

  it('rejects bad input', () => {
    expect(() => logFactorial(-1)).toThrow();
    expect(() => logFactorial(1.5)).toThrow();
  });
});

describe('binomUpperTail', () => {
  it('binomUpperTail(3, 10, 0.1) ≈ 0.070191 (given)', () => {
    // 1 - [0.9^10 + 10(0.1)(0.9^9) + 45(0.01)(0.9^8)]
    //   = 1 - [0.3486784401 + 0.387420489 + 0.1937102445] = 0.0701908264
    expect(binomUpperTail(3, 10, 0.1)).toBeCloseTo(0.070191, 6);
  });

  it('matches exact rational values for n = 1000, p = 0.02', () => {
    // Reference values computed with Python fractions (exact), 1 - sum_{k<x} C(n,k) p^k q^(n-k):
    //   x=22: 0.3554405187   x=28: 0.0506953319   x=30: 0.0206965187   x=40: 4.33987589e-5
    expect(binomUpperTail(22, 1000, 0.02)).toBeCloseTo(0.3554405187, 9);
    expect(binomUpperTail(28, 1000, 0.02)).toBeCloseTo(0.0506953319, 9);
    expect(binomUpperTail(30, 1000, 0.02)).toBeCloseTo(0.0206965187, 9);
    // Tiny tail: compare relative error.
    expect(binomUpperTail(40, 1000, 0.02) / 4.33987589474642e-5).toBeCloseTo(1, 8);
  });

  it('handles the lower-tail branch for large n', () => {
    // x = 150 is below the mean 200 of Binomial(10000, 0.02); exact value 0.9999157826.
    expect(binomUpperTail(150, 10000, 0.02)).toBeCloseTo(0.9999157826, 9);
  });

  it('edge cases', () => {
    expect(binomUpperTail(0, 50, 0.3)).toBe(1); // P(X >= 0) = 1
    expect(binomUpperTail(51, 50, 0.3)).toBe(0); // more than n is impossible
    expect(binomUpperTail(1, 10, 0)).toBe(0);
    expect(binomUpperTail(10, 10, 1)).toBe(1);
    expect(binomUpperTail(1, 1, 0.5)).toBeCloseTo(0.5, 15);
  });
});

describe('wilsonUpper', () => {
  it('wilsonUpper(0, 100) ≈ 0.036995 (given)', () => {
    // centre = 0 + 1.96²/200 = 0.019208; margin = 1.96 sqrt(1.96²/40000) = 0.019208
    // (0.038416) / (1 + 0.038416) = 0.036995
    expect(wilsonUpper(0, 100)).toBeCloseTo(0.036995, 6);
  });

  it('wilsonUpper(10, 100) ≈ 0.174367 (given)', () => {
    // centre = 0.1 + 0.019208 = 0.119208; margin = 1.96 sqrt(0.0009 + 0.00009604) = 0.0618578
    // (0.1810658) / 1.038416 = 0.174367
    expect(wilsonUpper(10, 100)).toBeCloseTo(0.174367, 6);
  });

  it('n = 0 means nothing is known', () => {
    expect(wilsonUpper(0, 0)).toBe(1);
  });
});

describe('pChartLimits', () => {
  it('computes p0 ± k sigma', () => {
    // sigma = sqrt(0.02 * 0.98 / 1000) = sqrt(1.96e-5) = 0.00442719
    const l = pChartLimits(0.02, 1000, 3);
    expect(l.sigma).toBeCloseTo(0.00442719, 8);
    expect(l.upper).toBeCloseTo(0.02 + 3 * 0.00442719, 7); // 0.0332816
    expect(l.lower).toBeCloseTo(0.02 - 3 * 0.00442719, 7); // 0.0067184
  });

  it('clips to [0, 1]', () => {
    // sigma = sqrt(0.02 * 0.98 / 10) = 0.04427; 0.02 - 3(0.04427) < 0 → 0
    expect(pChartLimits(0.02, 10, 3).lower).toBe(0);
    // sigma = sqrt(0.98 * 0.02 / 10) = 0.04427; 0.98 + 3(0.04427) > 1 → 1
    expect(pChartLimits(0.98, 10, 3).upper).toBe(1);
  });
});
