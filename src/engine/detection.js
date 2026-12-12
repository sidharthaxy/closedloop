// Spike detection with a p-chart (guide part 5). Pure JavaScript: no Forge imports.
//
// Input is weekly rows for ONE series (one station, or one station and shift: the caller picks
// the grouping): [{ weekStart: 'YYYY-MM-DD', parts, defects }].
//
// Rules, three of the Western Electric rules, evaluated on weeks with output only:
//   WE1_3SIGMA          this week's rate is above p0 + 3 sigma
//   WE2_2OF3_2SIGMA     2 of the last 3 weeks (this week included and above) are above p0 + 2 sigma
//   WE3_8_ABOVE_CENTRE  this week and the 7 before it are all above p0
// sigma is computed per week from that week's parts: sqrt(p0 (1 - p0) / n).
//
// Zero-output weeks (parts = 0) are skipped: they are not points on the chart and they do not
// break or extend a run (a plant shutdown is neither a spike nor a fix).
//
// A week whose expected defects (parts * p0) are below minExpected gives a WATCH, not a CAPA.

import { pChartLimits } from './stats.js';

export const RULES = Object.freeze({
  WE1: 'WE1_3SIGMA',
  WE2: 'WE2_2OF3_2SIGMA',
  WE3: 'WE3_8_ABOVE_CENTRE',
});

export const SIGNAL_STATUS = Object.freeze({ WATCH: 'WATCH', CAPA: 'CAPA' });

function validateRow(r) {
  if (typeof r.weekStart !== 'string') throw new TypeError('weekStart must be a YYYY-MM-DD string');
  if (!Number.isInteger(r.parts) || r.parts < 0) throw new RangeError(`parts must be a non-negative integer (${r.weekStart})`);
  if (!Number.isInteger(r.defects) || r.defects < 0) throw new RangeError(`defects must be a non-negative integer (${r.weekStart})`);
  if (r.defects > r.parts) throw new RangeError(`defects exceed parts in week ${r.weekStart}`);
}

/** Rows with output, sorted by week. Zero-output weeks are dropped here, once, for every rule. */
export function chartPoints(rows) {
  rows.forEach(validateRow);
  return rows
    .filter((r) => r.parts > 0)
    .slice()
    .sort((a, b) => (a.weekStart < b.weekStart ? -1 : a.weekStart > b.weekStart ? 1 : 0));
}

/**
 * Returns one signal per week where at least one rule fires.
 * @param {Array<{weekStart: string, parts: number, defects: number}>} rows
 * @param {{ p0: number, minExpected?: number, from?: string }} opts
 *   p0: the station's baseline rate (see selectBaseline)
 *   from: only report signals for weeks on or after this date (earlier weeks still count
 *         towards rules 2 and 3)
 */
export function detectSignals(rows, { p0, minExpected = 5, from = null }) {
  if (!(p0 >= 0 && p0 <= 1)) throw new RangeError(`p0 must be in [0, 1], got ${p0}`);
  const pts = chartPoints(rows).map((r) => {
    const rate = r.defects / r.parts;
    const l2 = pChartLimits(p0, r.parts, 2);
    const l3 = pChartLimits(p0, r.parts, 3);
    return {
      ...r,
      rate,
      sigma: l3.sigma,
      ucl2: l2.upper,
      ucl3: l3.upper,
      above2: rate > l2.upper,
      above3: rate > l3.upper,
      aboveCentre: rate > p0,
    };
  });

  const signals = [];
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    if (from && pt.weekStart < from) continue;
    const rules = [];
    if (pt.above3) rules.push(RULES.WE1);
    if (pt.above2 && i >= 2 && pts.slice(i - 2, i + 1).filter((q) => q.above2).length >= 2) {
      rules.push(RULES.WE2);
    }
    if (i >= 7 && pts.slice(i - 7, i + 1).every((q) => q.aboveCentre)) rules.push(RULES.WE3);
    if (!rules.length) continue;

    const expectedDefects = pt.parts * p0;
    signals.push({
      weekStart: pt.weekStart,
      rule: rules[0], // strongest rule first; all rules that fired are in `rules`
      rules,
      rate: pt.rate,
      baselineRate: p0,
      parts: pt.parts,
      defects: pt.defects,
      expectedDefects,
      ucl2: pt.ucl2,
      ucl3: pt.ucl3,
      status: expectedDefects < minExpected ? SIGNAL_STATUS.WATCH : SIGNAL_STATUS.CAPA,
    });
  }
  return signals;
}

/**
 * Baseline window (guide part 4): the last `weeks` weeks with output that end before `endBefore`,
 * skipping zero-output weeks and any week inside an excluded range (other CAPAs' verification
 * windows). Gives n0, x0 and p0 = x0 / n0.
 * @param {Array<{weekStart: string, parts: number, defects: number}>} rows
 * @param {{ endBefore: string, weeks?: number, exclude?: Array<{start: string, end: string}> }} opts
 */
export function selectBaseline(rows, { endBefore, weeks = 8, exclude = [] }) {
  const inExcluded = (w) => exclude.some((e) => w >= e.start && w <= e.end);
  const eligible = chartPoints(rows).filter((r) => r.weekStart < endBefore && !inExcluded(r.weekStart));
  const picked = eligible.slice(-weeks);
  const n0 = picked.reduce((s, r) => s + r.parts, 0);
  const x0 = picked.reduce((s, r) => s + r.defects, 0);
  return {
    start: picked.length ? picked[0].weekStart : null,
    end: picked.length ? picked[picked.length - 1].weekStart : null,
    weeksUsed: picked.length,
    n0,
    x0,
    p0: n0 > 0 ? x0 / n0 : null,
  };
}
