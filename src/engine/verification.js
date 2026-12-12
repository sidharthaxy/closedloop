// Verification (M7, guide part 4): effective date with its reason, checkpoints, the post-fix window,
// the basis of the numbers (defect code or total), "moved, not fixed", shared credit, and what each
// verdict does to the CAPA. Pure JavaScript: no Forge imports. The verdict itself is verdicts.js.

import { binomUpperTail } from './stats.js';
import { coverageDate } from './effectiveDate.js';
import { DEFAULT_CFG, VERDICTS, verdict } from './verdicts.js';

export const CHECKPOINTS = Object.freeze([30, 60, 90, 120]);
export const FINAL_DAY = 90;
export const ESCALATE_DAY = 120;

export const STAGES = Object.freeze({
  INVESTIGATE: 'INVESTIGATE', // no effective date yet (or reopened)
  VERIFY: 'VERIFY', // clock running, checks at day 30, 60, 90
  WAIT: 'WAIT', // past day 90 without a verdict either way; day 120 decides
  ESCALATED: 'ESCALATED', // quality manager decides
  CLOSED: 'CLOSED', // FIXED
  CLOSED_MANUAL: 'CLOSED_MANUAL', // closed in Jira without a verdict (still verified)
  UNDONE: 'UNDONE', // its import was undone
  DELETED: 'DELETED', // deleted in Jira
});

/** Stages whose CAPAs verification still looks at. */
export const VERIFIABLE = new Set([STAGES.INVESTIGATE, STAGES.VERIFY, STAGES.WAIT, STAGES.CLOSED_MANUAL]);

const DAY_MS = 86_400_000;
export const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * Effective date E with the reason when it is unknown. Unknown training is not zero: an operator
 * without a record (or with one dated after asOf) is not trained, and E waits.
 * @param input.sopChange  { sopCode, newVersion, publishedOn } of the approved change, or null
 * @param input.activeOperators  operator ids active on the roster at the CAPA's station and shift
 * @param input.training  [{ operatorId, sopCode, version, completedOn }]
 * @returns { date, reason, detail }
 */
export function effectiveDateFor({ sopChange, activeOperators, training, stationCode, shift, asOf, thresholdPct = 90 }) {
  const where = `${stationCode} shift ${shift}`;
  if (!sopChange || !sopChange.publishedOn) {
    return { date: null, reason: 'Waiting for an approved SOP change to be published.', detail: null };
  }
  const sop = `${sopChange.sopCode} v${sopChange.newVersion}`;
  const detail = { sopCode: sopChange.sopCode, version: sopChange.newVersion, publishedOn: sopChange.publishedOn };
  if (sopChange.publishedOn > asOf) {
    return { date: null, reason: `${sop} is published on ${sopChange.publishedOn}, after ${asOf}.`, detail };
  }
  const active = [...new Set(activeOperators)];
  const required = Math.ceil((active.length * thresholdPct) / 100);
  if (!active.length) {
    return { date: null, reason: `No active operators on the roster for ${where}: import the roster so training coverage can be measured.`, detail: { ...detail, active: 0, required: 0, trained: 0 } };
  }
  const records = training
    .filter((t) => t.sopCode === sopChange.sopCode && t.version >= sopChange.newVersion && t.completedOn && t.completedOn <= asOf)
    .map((t) => ({ operatorId: t.operatorId, completedAt: t.completedOn }));
  const trained = new Set(records.map((r) => r.operatorId).filter((id) => active.includes(id))).size;
  const covered = coverageDate(active, records, thresholdPct);
  const full = { ...detail, active: active.length, required, trained, coverageDate: covered };
  if (!covered) {
    return {
      date: null,
      reason: `${where}: ${trained} of ${active.length} active operators trained on ${sop} by ${asOf}; ${thresholdPct}% = ${required} needed. Operators without a training record count as not trained.`,
      detail: full,
    };
  }
  const date = sopChange.publishedOn > covered ? sopChange.publishedOn : covered;
  return {
    date,
    reason: null,
    detail: full,
    summary: `${sop} published ${sopChange.publishedOn}; ${required} of ${active.length} active operators on ${where} trained by ${covered}.`,
  };
}

/** Checkpoints at or before asOf that have no verdict yet, in order. */
export function checkpointsDue(effective, asOf, doneDays = []) {
  if (!effective || asOf < effective) return [];
  const day = daysBetween(effective, asOf);
  const done = new Set(doneDays.map(Number));
  return CHECKPOINTS.filter((cp) => cp <= day && !done.has(cp));
}

/** The next checkpoint after `cp`, as { day, date }, or null. */
export function nextCheckpoint(effective, cp) {
  const next = CHECKPOINTS.find((c) => c > cp);
  return next ? { day: next, date: addDays(effective, next) } : null;
}

/** Sums weeks with output in [from, to] (week_start dates). */
export function windowTotals(rows, from, to) {
  const weeks = rows.filter((r) => r.parts > 0 && r.weekStart >= from && r.weekStart <= to)
    .sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1));
  return {
    n: weeks.reduce((s, r) => s + r.parts, 0),
    x: weeks.reduce((s, r) => s + r.defects, 0),
    weeks: weeks.length,
    first: weeks[0]?.weekStart ?? null,
    last: weeks[weeks.length - 1]?.weekStart ?? null,
  };
}

/**
 * The numbers a verdict uses. Normally the CAPA's defect code (x = code defects, n = parts) with the
 * baseline recorded at detection. If a post-fix week with defects has no breakdown by code, the
 * code count cannot be trusted, so every window (baseline, spike, post-fix) uses total defects.
 * @param capa      { defectCode, n0, x0, ps, baselineStart, baselineEnd, spikeStart, spikeEnd }
 * @param codeRows  the CAPA's code series for its station and shift
 * @param totalRows the total series for the same station and shift
 * @param breakdownWeeks  Set of weeks that have any defect code row for that station and shift
 */
export function verdictBasis({ capa, codeRows, totalRows, breakdownWeeks, from, to }) {
  const post = windowTotals(totalRows, from, to);
  const missing = totalRows
    .filter((r) => r.parts > 0 && r.defects > 0 && r.weekStart >= from && r.weekStart <= to && !breakdownWeeks.has(r.weekStart))
    .map((r) => r.weekStart);
  if (!missing.length) {
    const code = windowTotals(codeRows, from, to);
    return { basis: 'code', label: capa.defectCode, n0: capa.n0, x0: capa.x0, ps: capa.ps, n1: code.n, x1: code.x, window: code, missingWeeks: [] };
  }
  const base = windowTotals(totalRows, capa.baselineStart, capa.baselineEnd);
  const spike = windowTotals(totalRows, capa.spikeStart, capa.spikeEnd ?? capa.spikeStart);
  return {
    basis: 'total',
    label: 'all defects',
    n0: base.n,
    x0: base.x,
    ps: spike.n ? spike.x / spike.n : capa.ps,
    n1: post.n,
    x1: post.x,
    window: post,
    missingWeeks: missing,
  };
}

/**
 * "Moved, not fixed": the rate dropped here, but at a neighbour (another shift of this station, or
 * the next station on the line) the same defect rose by the Not fixed rule over the same windows.
 * @param neighbours [{ label, rows }] series of the same defect code
 */
export function movedNotFixed({ neighbours, baselineStart, baselineEnd, from, to, alpha, minExpected }) {
  const out = [];
  for (const nb of neighbours) {
    const b = windowTotals(nb.rows, baselineStart, baselineEnd);
    const p = windowTotals(nb.rows, from, to);
    if (!b.n || !p.n) continue;
    const p0 = b.x / b.n;
    if (p0 <= 0 || p.n * p0 < minExpected) continue;
    const pValue = binomUpperTail(p.x, p.n, p0);
    if (pValue < alpha) out.push({ label: nb.label, p0, p1: p.x / p.n, n1: p.n, x1: p.x, pValue });
  }
  return out;
}

/**
 * Shared credit: other CAPAs at the same station whose fix took effect (or whose SOP change was
 * published) inside this CAPA's post-fix window. Their verdicts are joint.
 * @param others [{ issueKey, effectiveDate, sopPublishedOn }]
 */
export function sharedCredit({ issueKey, from, to, others }) {
  return others
    .filter((o) => o.issueKey !== issueKey)
    .filter((o) => [o.effectiveDate, o.sopPublishedOn].some((d) => d && d >= from && d <= to))
    .map((o) => o.issueKey)
    .sort();
}

/**
 * What a verdict at a checkpoint does to the CAPA.
 * @returns { stage, action: 'NONE' | 'CLOSE_FIXED' | 'REOPEN' | 'ESCALATE', reopenCount, stop }
 *   stop = true when later checkpoints of this clock are not evaluated.
 */
export function decide({ verdict, checkpoint, reopenCount = 0 }) {
  if (verdict === VERDICTS.FIXED) return { stage: STAGES.CLOSED, action: 'CLOSE_FIXED', reopenCount, stop: true };
  if (verdict === VERDICTS.NOT_FIXED) {
    const n = reopenCount + 1;
    if (n >= 2) return { stage: STAGES.ESCALATED, action: 'ESCALATE', reopenCount: n, stop: true, reopened: true };
    return { stage: STAGES.INVESTIGATE, action: 'REOPEN', reopenCount: n, stop: true, reopened: true };
  }
  if (verdict === VERDICTS.NOT_ENOUGH_DATA || verdict === VERDICTS.INCONCLUSIVE) {
    if (checkpoint >= ESCALATE_DAY) return { stage: STAGES.ESCALATED, action: 'ESCALATE', reopenCount, stop: true };
    if (checkpoint >= FINAL_DAY) return { stage: STAGES.WAIT, action: 'NONE', reopenCount, stop: false };
    return { stage: STAGES.VERIFY, action: 'NONE', reopenCount, stop: false };
  }
  return { stage: STAGES.VERIFY, action: 'NONE', reopenCount, stop: false }; // HOLDING
}

/**
 * One checkpoint of one CAPA: the window E .. E + checkpoint, its numbers, the verdict, and the
 * "moved, not fixed" and shared-credit notes. Rows after the check date are ignored, so the same
 * data gives the same verdict whether the checkpoint is evaluated on its day or later.
 * @param neighbours [{ label, rows }] the same defect code at the other shifts and the next station
 * @param others     [{ issueKey, effectiveDate, sopPublishedOn }] other CAPAs at the same station
 */
export function evaluateCheckpoint({
  capa, effective, checkpoint, codeRows, totalRows, breakdownWeeks, neighbours = [], others = [], cfg = {},
}) {
  const c = { ...DEFAULT_CFG, ...cfg };
  const to = addDays(effective, checkpoint);
  const basis = verdictBasis({ capa, codeRows, totalRows, breakdownWeeks, from: effective, to });
  const result = verdict({ x0: basis.x0, n0: basis.n0, x1: basis.x1, n1: basis.n1, ps: basis.ps, day: checkpoint, cfg: c });
  const improved = result.verdict === VERDICTS.HOLDING || result.verdict === VERDICTS.FIXED
    || (result.p1 !== null && result.p0 !== null && result.p1 < result.p0);
  const moved = improved
    ? movedNotFixed({
      neighbours, baselineStart: capa.baselineStart, baselineEnd: capa.baselineEnd,
      from: effective, to, alpha: result.alphaUsed, minExpected: c.minExpected,
    })
    : [];
  return {
    checkpoint,
    from: effective,
    to,
    basis,
    result,
    moved,
    joint: sharedCredit({ issueKey: capa.issueKey, from: effective, to, others }),
    next: nextCheckpoint(effective, checkpoint),
  };
}
