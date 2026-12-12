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

// ---------------------------------------------------------------------------------------------
// Station scan (M4): the series of one station, the rolling scan, the driving defect code, the
// numbers recorded on a CAPA, and the plan of what to do with new signals.
// ---------------------------------------------------------------------------------------------

/** Series code of a station-shift's total defect rate (all codes together). */
export const TOTAL = '*';
/** Defects with no defect code (CLAUDE.md: Outside-derived data, or line data without a breakdown). */
export const UNCODED = 'QC_FAIL';

export const DETECTION_DEFAULTS = Object.freeze({
  baselineWeeks: 8, // guide part 4
  minBaselineWeeks: 4, // "detection stays off until a line has enough parts" (guide part 10)
  minExpected: 5, // WATCH below this many expected defects (guide part 5)
  // Each week is evaluated once, when it first arrives (stations.scanned_through). On a station's
  // first scan only its latest week is reported, so importing years of history does not open
  // CAPAs for old noise.
  firstScanWeeks: 1,
});

const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The weekly series of one station.
 * @param production [{ week, shift, parts, defects }]  parts made and total defects
 * @param defects    [{ week, shift, defectCode, defects }]  the breakdown by code, if any
 * @returns [{ shift, code, rows: [{ weekStart, parts, defects }] }] where code is TOTAL or a defect
 *   code. Defects not broken down count as QC_FAIL, so a station with no breakdown has one code
 *   series, QC_FAIL, equal to its total.
 */
export function buildSeries(production, defects) {
  const byShift = new Map();
  for (const p of production) {
    if (!byShift.has(p.shift)) byShift.set(p.shift, new Map());
    const weeks = byShift.get(p.shift);
    const w = weeks.get(p.week) ?? { parts: 0, defects: 0, codes: new Map() };
    w.parts += p.parts;
    w.defects += p.defects;
    weeks.set(p.week, w);
  }
  for (const d of defects) {
    const w = byShift.get(d.shift)?.get(d.week);
    if (!w) continue; // a breakdown without line data cannot be a rate
    w.codes.set(d.defectCode, (w.codes.get(d.defectCode) ?? 0) + d.defects);
  }
  const out = [];
  for (const shift of [...byShift.keys()].sort()) {
    const weeks = [...byShift.get(shift).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    out.push({ shift, code: TOTAL, rows: weeks.map(([weekStart, w]) => ({ weekStart, parts: w.parts, defects: w.defects })) });
    // Pass 1: defects per code per week, with the defects not broken down as QC_FAIL.
    const perWeek = weeks.map(([, w]) => {
      let coded = 0;
      for (const n of w.codes.values()) coded += n;
      const perCode = new Map(w.codes);
      const rest = Math.max(0, w.defects - coded);
      if (rest > 0) perCode.set(UNCODED, (perCode.get(UNCODED) ?? 0) + rest);
      return perCode;
    });
    // Pass 2: one row per week for every code seen in this shift (0 in weeks without it).
    const codes = new Set(perWeek.flatMap((m) => [...m.keys()]));
    const codeRows = new Map([...codes].map((code) => [code, weeks.map(([weekStart, w], i) => ({
      weekStart, parts: w.parts, defects: Math.min(w.parts, perWeek[i].get(code) ?? 0),
    }))]));
    for (const code of [...codeRows.keys()].sort()) out.push({ shift, code, rows: codeRows.get(code) });
  }
  return out;
}

/**
 * Walks one series week by week. Each week is compared with the baseline: the `baselineWeeks` weeks
 * with output that end before the week, or, while a spike goes on, before the spike started (the
 * baseline is never moved onto the spike). Weeks that signalled are left out of later baselines.
 * Returns the signals of weeks on or after reportFrom, each with its baseline and spike start.
 */
export function scanSeries(rows, opts = {}) {
  const {
    baselineWeeks = DETECTION_DEFAULTS.baselineWeeks,
    minBaselineWeeks = DETECTION_DEFAULTS.minBaselineWeeks,
    minBaselineDefects = 0,
    minExpected = DETECTION_DEFAULTS.minExpected,
    exclude = [],
    reportFrom = null,
  } = opts;
  const pts = chartPoints(rows);
  const excl = [...exclude];
  const out = [];
  let spikeStart = null;
  for (let i = 0; i < pts.length; i++) {
    const w = pts[i].weekStart;
    const endBefore = spikeStart ?? w;
    const b = selectBaseline(pts, { endBefore, weeks: baselineWeeks, exclude: excl });
    if (b.weeksUsed < minBaselineWeeks || b.x0 < minBaselineDefects) {
      spikeStart = null;
      continue;
    }
    // Rules 2 and 3 look back at most 8 points; earlier points cannot change this week's result.
    const window = pts.slice(Math.max(0, i - 7), i + 1);
    const s = detectSignals(window, { p0: b.p0, minExpected, from: w })[0];
    if (!s) {
      spikeStart = null;
      continue;
    }
    if (!spikeStart) spikeStart = w;
    excl.push({ start: w, end: w });
    if (!reportFrom || w >= reportFrom) {
      out.push({ ...s, spikeStart, baseline: { start: b.start, end: b.end, weeksUsed: b.weeksUsed, n0: b.n0, x0: b.x0, p0: b.p0 } });
    }
  }
  return out;
}

/**
 * The CAPA numbers for one code series: the baseline that ends before the spike started, and the
 * spike window from spikeStart to weekStart (weeks with output only).
 */
export function capaNumbers(codeRows, { spikeStart, weekStart, exclude = [], baselineWeeks = DETECTION_DEFAULTS.baselineWeeks }) {
  const b = selectBaseline(codeRows, { endBefore: spikeStart, weeks: baselineWeeks, exclude });
  const spike = chartPoints(codeRows).filter((r) => r.weekStart >= spikeStart && r.weekStart <= weekStart);
  const spikeN = spike.reduce((s, r) => s + r.parts, 0);
  const spikeX = spike.reduce((s, r) => s + r.defects, 0);
  return {
    baselineStart: b.start,
    baselineEnd: b.end,
    baselineWeeks: b.weeksUsed,
    n0: b.n0,
    x0: b.x0,
    p0: b.p0,
    spikeStart,
    spikeEnd: spike.length ? spike[spike.length - 1].weekStart : weekStart,
    spikeWeeks: spike.length,
    spikeN,
    spikeX,
    ps: spikeN > 0 ? spikeX / spikeN : null,
  };
}

/**
 * The defect code that drove a total-rate signal: the code with the most defects above what its own
 * baseline predicts in that week. QC_FAIL if the station has no code series.
 */
export function drivingCode(codeSeries, { weekStart, endBefore, exclude = () => [], baselineWeeks = DETECTION_DEFAULTS.baselineWeeks }) {
  let best = null;
  for (const s of codeSeries) {
    const row = s.rows.find((r) => r.weekStart === weekStart);
    if (!row || row.parts === 0) continue;
    const b = selectBaseline(s.rows, { endBefore, weeks: baselineWeeks, exclude: exclude(s.code) });
    const excess = row.defects - row.parts * (b.p0 ?? 0);
    const better = !best || excess > best.excess || (excess === best.excess && (row.defects > best.defects || (row.defects === best.defects && s.code < best.code)));
    if (better) best = { code: s.code, excess, defects: row.defects };
  }
  return best ? best.code : UNCODED;
}

/**
 * The signals of one station in the weeks not evaluated before.
 * @param series   from buildSeries
 * @param opts     { minExpected, baselineWeeks, minBaselineWeeks, firstScanWeeks,
 *                   scannedThrough: last week evaluated before (null on the first scan),
 *                   exclude(code) -> [{start, end}] ranges to keep out of baselines }
 * @returns { latestWeek, reportFrom, signals: [{ shift, seriesCode, defectCode, weekStart, rule,
 *             rules, rate, parts, defects, expectedDefects, ucl3, status, spikeStart, baseline, capa }] }
 *   seriesCode is TOTAL or the code; defectCode is the code that drove the signal (the CAPA key);
 *   capa holds the CAPA numbers for defectCode in that shift.
 */
export function detectStation(series, opts = {}) {
  const o = { ...DETECTION_DEFAULTS, exclude: () => [], ...opts };
  let latest = null;
  for (const s of series) for (const r of s.rows) if (r.parts > 0 && (!latest || r.weekStart > latest)) latest = r.weekStart;
  if (!latest) return { latestWeek: null, reportFrom: null, signals: [] };
  // reportFrom: an explicit start (re-checking recorded signals after an undo), else the week after
  // the last one evaluated, else the latest firstScanWeeks weeks.
  const reportFrom = o.reportFrom
    ?? (o.scannedThrough ? addDays(o.scannedThrough, 1) : addDays(latest, -7 * (o.firstScanWeeks - 1)));
  if (reportFrom > latest) return { latestWeek: latest, reportFrom, signals: [] };
  const out = [];
  for (const s of series) {
    const isTotal = s.code === TOTAL;
    const codeSeries = series.filter((c) => c.shift === s.shift && c.code !== TOTAL);
    const found = scanSeries(s.rows, {
      baselineWeeks: o.baselineWeeks,
      minBaselineWeeks: o.minBaselineWeeks,
      // A code series needs enough volume: at least minExpected defects in its baseline.
      minBaselineDefects: isTotal ? 0 : o.minExpected,
      minExpected: o.minExpected,
      exclude: o.exclude(s.code),
      reportFrom,
    });
    for (const sig of found) {
      const defectCode = isTotal
        ? drivingCode(codeSeries, { weekStart: sig.weekStart, endBefore: sig.spikeStart, exclude: o.exclude, baselineWeeks: o.baselineWeeks })
        : s.code;
      const codeRows = (codeSeries.find((c) => c.code === defectCode) ?? s).rows;
      out.push({
        shift: s.shift,
        seriesCode: s.code,
        defectCode,
        weekStart: sig.weekStart,
        rule: sig.rule,
        rules: sig.rules,
        rate: sig.rate,
        parts: sig.parts,
        defects: sig.defects,
        expectedDefects: sig.expectedDefects,
        ucl3: sig.ucl3,
        status: sig.status,
        spikeStart: sig.spikeStart,
        baseline: sig.baseline,
        capa: capaNumbers(codeRows, { spikeStart: sig.spikeStart, weekStart: sig.weekStart, exclude: o.exclude(defectCode), baselineWeeks: o.baselineWeeks }),
      });
    }
  }
  return { latestWeek: latest, reportFrom, signals: out };
}

const SIGNAL_ORDER = (a, b) =>
  (a.weekStart < b.weekStart ? -1 : a.weekStart > b.weekStart ? 1 : 0)
  || (a.status === b.status ? 0 : a.status === SIGNAL_STATUS.CAPA ? -1 : 1)
  || ((a.seriesCode === TOTAL) - (b.seriesCode === TOTAL))
  || (b.rate / Math.max(b.baseline.p0, 1e-9) - a.rate / Math.max(a.baseline.p0, 1e-9));

/**
 * What to do with new signals of one station. A CAPA is keyed by station + defect code: a CAPA
 * signal opens a CAPA unless one is open for that code (then it is attached); later signals in the
 * same run attach to the CAPA it opened. WATCH signals are recorded only.
 * @param signals   new signals (not recorded before), each with an id
 * @param openCapas Map(defectCode -> issueKey) of open CAPAs at this station
 * @returns [{ type: 'create' | 'attach' | 'watch', signal, capaKey?, openerId? }]
 */
export function planActions(signals, openCapas) {
  const open = new Map(openCapas);
  const opened = new Map();
  const actions = [];
  for (const s of [...signals].sort(SIGNAL_ORDER)) {
    if (s.status !== SIGNAL_STATUS.CAPA) {
      actions.push({ type: 'watch', signal: s });
    } else if (open.has(s.defectCode)) {
      actions.push({ type: 'attach', signal: s, capaKey: open.get(s.defectCode) });
    } else if (opened.has(s.defectCode)) {
      actions.push({ type: 'attach', signal: s, openerId: opened.get(s.defectCode) });
    } else {
      actions.push({ type: 'create', signal: s });
      opened.set(s.defectCode, s.id);
    }
  }
  return actions;
}
