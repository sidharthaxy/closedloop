// What a CAPA says in Jira: summary, description and comments (Atlassian Document Format), and the
// `closedloop` issue property (guide 6.2). Pure: no Forge imports, so the wording is unit-tested.
// Numbers only, never names (CLAUDE.md): no operator appears anywhere here.

import { RULES, TOTAL } from '../engine/detection.js';
import { defectLabel, per100, stationLabel, verdictBadge } from '../lib/present.js';

export const PROPERTY_KEY = 'closedloop';
export const STAGE = Object.freeze({
  INVESTIGATE: 'INVESTIGATE', VERIFY: 'VERIFY', WAIT: 'WAIT', ESCALATED: 'ESCALATED',
  CLOSED: 'CLOSED', CLOSED_MANUAL: 'CLOSED_MANUAL', UNDONE: 'UNDONE', DELETED: 'DELETED',
});

export const RULE_TEXT = {
  [RULES.WE1]: 'one week above the 3σ limit',
  [RULES.WE2]: '2 of the last 3 weeks above the 2σ limit',
  [RULES.WE3]: '8 weeks in a row above the baseline rate',
};

export const fmtInt = (n) => Number(n).toLocaleString('en-US');
/** A rate as everywhere else in ClosedLoop: "2.8 per 100 parts" (two decimals under 1). */
export function pct(r) {
  if (r === null || r === undefined || Number.isNaN(r)) return '–';
  return `${per100(r)} per 100 parts`;
}
const weeksText = (start, end, n) => (start === end ? `${start} (1 week)` : `${start} to ${end} (${n} weeks with output)`);

// ---------- ADF ----------

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const strong = (t) => text(t, [{ type: 'strong' }]);
const para = (...parts) => ({ type: 'paragraph', content: parts.filter((x) => x !== '' && x != null).map((x) => (typeof x === 'string' ? text(x) : x)) });
const heading = (level, t) => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const bullets = (items) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [para(...[].concat(i))] })) });
const cell = (t, header) => ({ type: header ? 'tableHeader' : 'tableCell', attrs: {}, content: [para(t === '' || t == null ? '–' : String(t))] });
const table = (header, rows) => ({
  type: 'table',
  attrs: { isNumberColumnEnabled: false, layout: 'default' },
  content: [
    { type: 'tableRow', content: header.map((h) => cell(h, true)) },
    ...rows.map((r) => ({ type: 'tableRow', content: r.map((c) => cell(c, false)) })),
  ],
});
export const doc = (...content) => ({ type: 'doc', version: 1, content });

/** One line per signal: which series, which week, which rules, rate against the 3σ limit. */
export function signalLine(s) {
  const series = s.seriesCode === TOTAL ? 'All defects' : defectLabel(s.seriesCode);
  const rules = s.rules.map((r) => RULE_TEXT[r] ?? r).join('; ');
  const driver = s.seriesCode === TOTAL ? ` ${defectLabel(s.defectCode)} added the most defects above its own normal rate.` : '';
  return `${series}, shift ${s.shift}, week of ${s.weekStart}: ${rules} (${fmtInt(s.defects)} of ${fmtInt(s.parts)} parts = ${pct(s.rate)}; `
    + `normal ${pct(s.baseline.p0)}, 3σ limit ${pct(s.ucl3)}).${driver}`;
}

// ---------- a new CAPA ----------

/**
 * c = { stationId, stationCode, shift, defectCode, weekStart, numbers (capaNumbers), signals,
 *       signalId, settings: { minExpected, baselineWeeks }, demo }
 */
export function capaSummary(c) {
  const n = c.numbers;
  return `${stationLabel(c.stationCode)}, shift ${c.shift}: ${defectLabel(c.defectCode)} at ${pct(n.ps)} (normal ${per100(n.p0) ?? '–'})`.slice(0, 255);
}

export function capaDescription(c) {
  const n = c.numbers;
  const expected = n.p0 === null ? null : n.spikeN * n.p0;
  return doc(
    heading(3, 'Defect spike found by ClosedLoop'),
    para(
      strong(stationLabel(c.stationCode)), ', shift ', strong(c.shift), ', ', strong(defectLabel(c.defectCode)), ` (code ${c.defectCode})`,
      `: in the week of ${c.weekStart} it reached ${pct(n.ps)}, against ${pct(n.p0)} before the spike.`,
    ),
    table(
      ['Window', 'Weeks', 'Parts made', `${defectLabel(c.defectCode)} defects`, 'Rate'],
      [
        ['Baseline (before the spike)', n.baselineStart ? weeksText(n.baselineStart, n.baselineEnd, n.baselineWeeks) : 'none', fmtInt(n.n0), fmtInt(n.x0), pct(n.p0)],
        ['Spike', weeksText(n.spikeStart, n.spikeEnd, n.spikeWeeks), fmtInt(n.spikeN), fmtInt(n.spikeX), pct(n.ps)],
      ],
    ),
    para(expected === null ? '' : `At the baseline rate, ${expected.toFixed(1)} defects were expected in the spike window; ${fmtInt(n.spikeX)} were found.`),
    heading(4, 'Rules that fired'),
    bullets(c.signals.map(signalLine)),
    heading(4, 'What happens next'),
    para(
      'ClosedLoop keeps this CAPA open until the data proves the fix. The clock starts when the corrected SOP is '
      + 'published and 90% of the affected operators are trained; at day 30, 60 and 90 the rate is compared '
      + 'with the baseline above. Rates are defects per 100 parts made; weeks with no output are skipped.',
    ),
    para(
      `Detection: p-chart on weekly rates per station and shift, Western Electric rules 1 to 3, baseline of `
      + `${c.settings.baselineWeeks} weeks with output before the spike, WATCH instead of CAPA under `
      + `${c.settings.minExpected} expected defects.`,
    ),
  );
}

/** The `closedloop` issue property, in the shape of guide 6.2 (plus the detection that opened it). */
export function capaProperty(c) {
  return {
    stage: STAGE.INVESTIGATE,
    stationId: c.stationId,
    stationCode: c.stationCode,
    shift: c.shift,
    defectCode: c.defectCode,
    rootCause: { category: null, systemicCause: null, proposedBy: null, pickedBy: null },
    reopenCount: 0,
    effectiveDate: null,
    sopPageId: null,
    sopVersionAtE: null,
    demo: Boolean(c.demo),
    detection: { signalId: c.signalId, weekStart: c.weekStart, rules: [...new Set(c.signals.flatMap((s) => s.rules))] },
  };
}

// ---------- signals attached to an open CAPA ----------

/**
 * capa: the capas row; signals: the new signals attached in this run; spike: updated spike numbers
 * (or null when the new weeks are in another shift than the CAPA's).
 */
export function attachComment(capa, signals, spike) {
  const weeks = [...new Set(signals.map((s) => s.weekStart))].sort();
  const shifts = [...new Set(signals.map((s) => s.shift))].sort();
  const content = [
    para(strong('New spike week attached by ClosedLoop'), `: week of ${weeks.join(', ')}, shift ${shifts.join(', ')}. Same station and defect code, so no new CAPA was opened.`),
    bullets(signals.map(signalLine)),
  ];
  if (spike) {
    content.push(para(
      `Spike window now ${spike.spikeStart === spike.spikeEnd ? spike.spikeStart : `${spike.spikeStart} to ${spike.spikeEnd}`}: `
      + `${fmtInt(spike.spikeX)} ${capa.defectCode} defects in ${fmtInt(spike.spikeN)} parts = ${pct(spike.ps)} `
      + `(baseline ${pct(capa.n0 ? capa.x0 / capa.n0 : null)}, unchanged).`,
    ));
  }
  const other = shifts.filter((s) => s !== capa.shift);
  if (other.length) {
    content.push(para(`Shift ${other.join(', ')} is not the shift this CAPA was opened for (shift ${capa.shift}): the spike may be spreading.`));
  }
  return doc(...content);
}

// ---------- verification (M7) ----------

/** The verdict names every screen, comment and page uses (one table: src/lib/present.js). */
export const VERDICT_TEXT = Object.freeze(Object.fromEntries(
  ['NOT_ENOUGH_DATA', 'NOT_FIXED', 'INCONCLUSIVE', 'HOLDING', 'FIXED'].map((v) => [v, verdictBadge(v).text]),
));

const num4 = (v) => (v === null || v === undefined ? '–' : v < 0.0001 ? v.toExponential(2) : v.toFixed(4));
const simNote = (sim) => (sim ? para(text(`Simulated date ${sim}: made with the time slider on the Demo tab, not on a real day.`, [{ type: 'em' }])) : null);

/** The clock started: E and how it was reached. */
export function clockStartedComment({ effective, summary, simulated }) {
  return doc(...[
    para(strong('Verification clock started'), `: effective date ${effective}.`),
    para(summary),
    para(`Checks at day 30 (${addDaysIso(effective, 30)}), day 60 (${addDaysIso(effective, 60)}) and day 90 (${addDaysIso(effective, 90)}), against the baseline rate before the spike.`),
    simNote(simulated),
  ].filter(Boolean));
}

/** Why the clock has not started (unknown training is not zero). */
export function clockWaitingComment({ reason, simulated }) {
  return doc(...[para(strong('Verification clock not started'), `: ${reason}`), simNote(simulated)].filter(Boolean));
}

const ACTION_TEXT = {
  CLOSE_FIXED: () => 'Holding at day 90: the fix is verified. ClosedLoop moves this CAPA to Done and records it as Fixed on the scorecard.',
  REOPEN: (d) => `Back to Investigate (reopen ${d.reopenCount}). The verification clock stops; it starts again from the next approved SOP change. A cause proposed before, or "training alone" a second time, is not accepted.`,
  ESCALATE: (d, cp) => (d.reopened
    ? `Second reopen: escalated to the quality manager (reopen ${d.reopenCount}).`
    : `Still ${cp >= 120 ? 'without a verdict at day 120' : 'unresolved'}: escalated to the quality manager. They may close on judgement with a written reason, marked "closed without statistical proof".`),
};

/**
 * One checkpoint verdict. ev = evaluateCheckpoint() result, d = decide() result.
 * capa = { defectCode }, cfg = { margin, minExpected }.
 */
export function verdictComment({ capa, ev, d, simulated }) {
  const r = ev.result;
  const b = ev.basis;
  const label = b.basis === 'code' ? `${capa.defectCode} defects` : 'defects (all codes)';
  const rows = [
    ['Post-fix window', `${ev.from} to ${ev.to} (${b.window.weeks} weeks with output)`],
    ['Parts made (n1)', fmtInt(b.n1)],
    [`${label} (x1)`, fmtInt(b.x1)],
    ['Rate p1 = x1 / n1', pct(r.p1)],
    ['Baseline rate p0', `${pct(r.p0)} (${fmtInt(b.x0)} of ${fmtInt(b.n0)} parts)`],
    ['Spike rate ps', pct(b.ps)],
    ['Wilson 95% upper bound of p1', pct(r.upper95)],
    [`${r.margin} × p0`, pct(r.p0 === null ? null : r.margin * r.p0)],
    ['p-value, one-sided exact binomial (p1 > p0)', num4(r.pValue)],
    ['Alpha used', String(r.alphaUsed)],
    ['Defects expected at p0', r.expectedDefects.toFixed(1)],
  ];
  const content = [
    heading(3, `Day ${ev.checkpoint} check: ${VERDICT_TEXT[r.verdict]}`),
    para(r.reason, r.moreParts ? ` About ${fmtInt(r.moreParts)} more parts are needed.` : ''),
    table(['Measure', 'Value'], rows),
  ];
  if (b.basis === 'total') {
    content.push(para(strong('Breakdown by defect code missing'), ` for the week(s) of ${b.missingWeeks.join(', ')}: this verdict uses all defects in every window (baseline, spike and post-fix), not ${capa.defectCode} alone.`));
  }
  for (const m of ev.moved) {
    content.push(para(strong('Moved, not fixed?'), ` At ${m.label} the same defect rose to ${pct(m.p1)} (${fmtInt(m.x1)} of ${fmtInt(m.n1)} parts) against ${pct(m.p0)} before, p = ${num4(m.pValue)}. Open a linked investigation there.`));
  }
  if (ev.joint.length) {
    content.push(para(strong('Shared credit'), `: ${ev.joint.join(', ')} also changed this station inside the post-fix window, so this is a joint verdict with ${ev.joint.length === 1 ? 'it' : 'them'}.`));
  }
  const action = ACTION_TEXT[d.action];
  if (action) content.push(para(action(d, ev.checkpoint)));
  else if (ev.next) content.push(para(`Next check: day ${ev.next.day} on ${ev.next.date}.`));
  content.push(simNote(simulated));
  return doc(...content.filter(Boolean));
}

/** An import corrected weeks a closed CAPA's numbers used. The CAPA itself is left as it was. */
export function correctedClosedComment({ stationCode, weeks, fileNames }) {
  const list = weeks.length > 6 ? `${weeks.slice(0, 6).join(', ')} and ${weeks.length - 6} more` : weeks.join(', ');
  return doc(
    para(strong('Past data corrected'), `: ${fileNames.length ? fileNames.join(', ') : 'an import'} changed ${stationLabel(stationCode)} for the week${weeks.length === 1 ? '' : 's'} of ${list}, which this CAPA's numbers used.`),
    para('This CAPA is closed, so ClosedLoop did not reopen it or change its verdict: it keeps the numbers it was decided on. If the correction matters, review it and raise a new CAPA.'),
  );
}

/** The import a CAPA came from was undone. */
export function undoneComment({ fileNames, reason }) {
  return doc(para(strong('Import undone'), `: ${fileNames.length ? fileNames.join(', ') : 'an import'} was removed from ClosedLoop. ${reason}`));
}

function addDaysIso(iso, days) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
