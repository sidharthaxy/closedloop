// The five verdicts (guide part 4). Pure JavaScript: no Forge imports.
//
// Order is binding:
//   1. NOT_ENOUGH_DATA  n1 * p0 < minExpected
//   2. NOT_FIXED        P(X >= x1 | n1, p0) < alpha   (alphaEarly before day 90, alpha from day 90)
//   3. INCONCLUSIVE     Wilson 95% upper bound of p1 > margin * p0
//   4. INCONCLUSIVE     p1 >= ps (not clearly below the spike)
//   5. HOLDING          day < 90
//   6. FIXED            day >= 90

import { binomUpperTail, wilsonUpper } from './stats.js';

export const VERDICTS = Object.freeze({
  NOT_ENOUGH_DATA: 'NOT_ENOUGH_DATA',
  NOT_FIXED: 'NOT_FIXED',
  INCONCLUSIVE: 'INCONCLUSIVE',
  HOLDING: 'HOLDING',
  FIXED: 'FIXED',
});

// Defaults from guide part 4 / 6.4. Stored in the settings table and shown on each CAPA.
export const DEFAULT_CFG = Object.freeze({
  minExpected: 5,
  margin: 1.25,
  alpha: 0.05,
  alphaEarly: 0.01,
  finalDay: 90,
});

function checkCount(name, v) {
  if (!Number.isInteger(v) || v < 0) throw new RangeError(`${name} must be a non-negative integer, got ${v}`);
}

/**
 * @param {object} input
 * @param {number} input.x0  baseline defects
 * @param {number} input.n0  baseline parts made (zero-output weeks already skipped)
 * @param {number} input.x1  post-fix defects since the effective date
 * @param {number} input.n1  post-fix parts made since the effective date
 * @param {number} input.ps  spike-window defect rate (defects per part)
 * @param {number} input.day days since the effective date at the check date
 * @param {object} [input.cfg] overrides for DEFAULT_CFG
 * @returns {{ verdict: string, reason: string, p0: number|null, p1: number|null,
 *   upper95: number|null, pValue: number|null, expectedDefects: number, alphaUsed: number,
 *   margin: number, minExpected: number, moreParts: number|null }}
 */
export function verdict({ x0, n0, x1, n1, ps, day, cfg = {} }) {
  const c = { ...DEFAULT_CFG, ...cfg };
  checkCount('x0', x0);
  checkCount('n0', n0);
  checkCount('x1', x1);
  checkCount('n1', n1);
  if (x0 > n0) throw new RangeError('x0 cannot exceed n0');
  if (x1 > n1) throw new RangeError('x1 cannot exceed n1');
  if (!(typeof day === 'number' && day >= 0)) throw new RangeError(`day must be >= 0, got ${day}`);
  if (!(typeof ps === 'number' && ps >= 0 && ps <= 1)) throw new RangeError(`ps must be in [0, 1], got ${ps}`);

  const p0 = n0 > 0 ? x0 / n0 : null;
  const p1 = n1 > 0 ? x1 / n1 : null;
  const alphaUsed = day < c.finalDay ? c.alphaEarly : c.alpha;
  const expectedDefects = p0 === null ? 0 : n1 * p0;
  const base = {
    p0,
    p1,
    upper95: n1 > 0 ? wilsonUpper(x1, n1) : null,
    pValue: n1 > 0 && p0 !== null ? binomUpperTail(x1, n1, p0) : null,
    expectedDefects,
    alphaUsed,
    margin: c.margin,
    minExpected: c.minExpected,
    moreParts: null,
  };

  // 1. Not enough data. Also covers an empty or zero-rate baseline: with p0 = 0 no number of
  //    parts can reach minExpected, so the CAPA waits for a person (escalation at day 120).
  if (expectedDefects < c.minExpected) {
    const moreParts = p0 ? Math.max(0, Math.ceil(c.minExpected / p0) - n1) : null;
    return {
      ...base,
      verdict: VERDICTS.NOT_ENOUGH_DATA,
      moreParts,
      reason: p0
        ? `Expected ${round(expectedDefects)} defects at the baseline rate; need at least ${c.minExpected}.`
        : 'Baseline rate is zero or missing, so the binomial test cannot be applied.',
    };
  }

  // 2. Not fixed: defects clearly above baseline.
  if (base.pValue < alphaUsed) {
    return {
      ...base,
      verdict: VERDICTS.NOT_FIXED,
      reason: `P(X >= ${x1}) = ${fmt(base.pValue)} at the baseline rate, below alpha ${alphaUsed}.`,
    };
  }

  // 3. Inconclusive: cannot rule out a rate more than margin x baseline.
  if (base.upper95 > c.margin * p0) {
    return {
      ...base,
      verdict: VERDICTS.INCONCLUSIVE,
      reason: `Wilson 95% upper bound ${fmt(base.upper95)} is above ${c.margin} x baseline (${fmt(c.margin * p0)}).`,
    };
  }

  // 4. Inconclusive: not clearly below the spike rate.
  if (p1 >= ps) {
    return {
      ...base,
      verdict: VERDICTS.INCONCLUSIVE,
      reason: `Post-fix rate ${fmt(p1)} is not below the spike rate ${fmt(ps)}.`,
    };
  }

  // 5 and 6.
  if (day >= c.finalDay) {
    return { ...base, verdict: VERDICTS.FIXED, reason: `Holding at day ${day}: fix verified.` };
  }
  return { ...base, verdict: VERDICTS.HOLDING, reason: `Holding at day ${day}; next checkpoint pending.` };
}

function round(v) {
  return Math.round(v * 100) / 100;
}

function fmt(v) {
  return Number(v).toPrecision(4);
}
