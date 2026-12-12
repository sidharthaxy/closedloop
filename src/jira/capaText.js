// What a CAPA says in Jira: summary, description and comments (Atlassian Document Format), and the
// `closedloop` issue property (guide 6.2). Pure: no Forge imports, so the wording is unit-tested.
// Numbers only, never names (CLAUDE.md): no operator appears anywhere here.

import { RULES, TOTAL } from '../engine/detection.js';

export const PROPERTY_KEY = 'closedloop';
export const STAGE = Object.freeze({
  INVESTIGATE: 'INVESTIGATE', VERIFY: 'VERIFY', WAIT: 'WAIT', ESCALATED: 'ESCALATED',
  CLOSED: 'CLOSED', CLOSED_MANUAL: 'CLOSED_MANUAL', UNDONE: 'UNDONE', DELETED: 'DELETED',
});

const RULE_TEXT = {
  [RULES.WE1]: 'one week above the 3σ limit',
  [RULES.WE2]: '2 of the last 3 weeks above the 2σ limit',
  [RULES.WE3]: '8 weeks in a row above the baseline rate',
};

export const fmtInt = (n) => Number(n).toLocaleString('en-US');
export function pct(r) {
  if (r === null || r === undefined || Number.isNaN(r)) return '–';
  const v = r * 100;
  return `${v < 1 ? v.toFixed(3) : v.toFixed(2)}%`;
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
  const series = s.seriesCode === TOTAL ? 'Total defect rate' : `${s.seriesCode} rate`;
  const rules = s.rules.map((r) => RULE_TEXT[r] ?? r).join('; ');
  const driver = s.seriesCode === TOTAL ? ` ${s.defectCode} added the most defects above its own baseline.` : '';
  return `${series}, shift ${s.shift}, week of ${s.weekStart}: ${rules} (${pct(s.rate)} = ${fmtInt(s.defects)} of ${fmtInt(s.parts)} parts; `
    + `baseline ${pct(s.baseline.p0)}, 3σ limit ${pct(s.ucl3)}).${driver}`;
}

// ---------- a new CAPA ----------

/**
 * c = { stationId, stationCode, shift, defectCode, weekStart, numbers (capaNumbers), signals,
 *       signalId, settings: { minExpected, baselineWeeks }, demo }
 */
export function capaSummary(c) {
  const n = c.numbers;
  return `${c.stationCode} shift ${c.shift}: ${c.defectCode} defect rate ${pct(n.ps)} vs baseline ${pct(n.p0)}`.slice(0, 255);
}

export function capaDescription(c) {
  const n = c.numbers;
  const expected = n.p0 === null ? null : n.spikeN * n.p0;
  return doc(
    heading(3, 'Defect spike found by ClosedLoop'),
    para(
      'Station ', strong(c.stationCode), ', shift ', strong(c.shift), ', defect code ', strong(c.defectCode),
      `: in the week of ${c.weekStart} the defect rate was ${pct(n.ps)} of parts made, against ${pct(n.p0)} before the spike.`,
    ),
    table(
      ['Window', 'Weeks', 'Parts made', `${c.defectCode} defects`, 'Rate'],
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
      + 'published and 90% of the affected operators are trained; at day 30, 60 and 90 the defect rate is compared '
      + 'with the baseline above. Rates are defects per part made; weeks with no output are skipped.',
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
