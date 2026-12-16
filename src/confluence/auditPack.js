// The audit pack (M9): one Confluence page per closure, under "Audit packs" in the QMS space.
// Spike and baseline numbers, the root cause, the SOP versions before and after with the step
// change, training records (operator ids only, never names), every verdict with its numbers and
// dates, and the final decision. A close without proof is marked at the top.
// Pure: returns Confluence storage format from rows the writer (src/capa/auditPack.js) reads.

import { CATEGORIES } from '../engine/rootCause.js';
import { pct, VERDICT_TEXT } from '../jira/capaText.js';
import { defectLabel, stationLabel } from '../lib/present.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (s) => `<p>${esc(s)}</p>`;
const h = (n, s) => `<h${n}>${esc(s)}</h${n}>`;
const cell = (c, head) => (head ? `<th><p>${esc(c)}</p></th>` : `<td><p>${esc(c === null || c === undefined || c === '' ? '–' : c)}</p></td>`);
const table = (head, rows) => `<table><tbody><tr>${head.map((c) => cell(c, true)).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => cell(c)).join('')}</tr>`).join('')}</tbody></table>`;
const macro = (name, title, body) => `<ac:structured-macro ac:name="${name}">${title ? `<ac:parameter ac:name="title">${esc(title)}</ac:parameter>` : ''}<ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;
// A user mention by account id: Confluence shows the person's current name; ClosedLoop stores none.
const mention = (accountId) => (accountId ? `<ac:link><ri:user ri:account-id="${esc(accountId)}" /></ac:link>` : 'ClosedLoop');
const num4 = (v) => (v === null || v === undefined ? '–' : v < 0.0001 ? v.toExponential(2) : v.toFixed(4));
const int = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));

/** Page title: unique per CAPA, round and kind of closure. */
export function auditPackTitle(c) {
  const round = c.round > 0 ? ` · round ${c.round + 1}` : '';
  const kind = c.basis === 'MANAGER' ? ' · closed without proof' : '';
  return `Audit pack · ${c.capaKey} · ${stationLabel(c.stationCode)}, shift ${c.shift}, ${defectLabel(c.defectCode ?? 'QC_FAIL')}${round}${kind}`;
}

/**
 * @param c { capaKey, stationCode, shift, defectCode, round, basis: 'FIXED'|'MANAGER', decidedOn, decidedBy, reason,
 *            simulated, baseline: { start, end, n, x }, spike: { start, end, n, x },
 *            cause: { category, systemicCause, source } | null,
 *            sopChanges: [{ sopCode, baseVersion, newVersion, stepNo, before, after, publishedOn, decidedBy, history }],
 *            training: [{ sopCode, version, shift, active, records: [{ operatorId, completedOn }] }],
 *            verdicts: [{ checkpoint, asOf, effectiveDate, n1, x1, p1, upper95, pValue, verdict, note, simulated }] }
 */
export function auditPackStorage(c) {
  const where = `${stationLabel(c.stationCode)}, shift ${c.shift}, ${defectLabel(c.defectCode)}`;
  const p0 = c.baseline?.n ? c.baseline.x / c.baseline.n : null;
  const ps = c.spike?.n ? c.spike.x / c.spike.n : null;
  const last = c.verdicts[c.verdicts.length - 1] ?? null;
  const out = [];

  if (c.basis === 'MANAGER') {
    out.push(macro('warning', 'Closed without proof', [
      p(`A manager closed ${c.capaKey} on ${c.decidedOn} without a FIXED verdict. The defect data has not shown that the fix held against the rate before the spike.`),
      `<p><strong>Closed by:</strong> ${mention(c.decidedBy)}</p>`,
      `<p><strong>Reason given:</strong> ${esc(c.reason)}</p>`,
    ].join('')));
  } else {
    out.push(macro('info', 'Closed with proof', p(`ClosedLoop closed ${c.capaKey} on ${c.decidedOn}: the day-90 verdict is FIXED (${last ? `${pct(last.p1)} after the fix against ${pct(p0)} before the spike` : 'see the verdicts below'}).`)));
  }
  if (c.simulated) out.push(p(`Some dates are simulated: made with the time slider on the Demo tab, not on a real day (as of ${c.decidedOn}).`));
  out.push(p(`${where}. Rates are defects per 100 parts made; weeks with no output are skipped. Operators appear by id only.`));

  out.push(h(2, 'The spike and the baseline'));
  out.push(table(['Window', 'Weeks', 'Parts made', 'Defects', 'Rate'], [
    ['Baseline (before the spike)', `${c.baseline?.start ?? '–'} to ${c.baseline?.end ?? '–'}`, int(c.baseline?.n), int(c.baseline?.x), pct(p0)],
    ['Spike', `${c.spike?.start ?? '–'} to ${c.spike?.end ?? '–'}`, int(c.spike?.n), int(c.spike?.x), pct(ps)],
  ]));

  out.push(h(2, 'Root cause'));
  if (c.cause) {
    out.push(p(`Category: ${CATEGORIES[c.cause.category] ?? c.cause.category}.`));
    out.push(p(`Systemic cause: ${c.cause.systemicCause ? String(c.cause.systemicCause).trim().replace(/[.\s]+$/, '') : 'none recorded'}.`));
    out.push(p(c.cause.source === 'proposal' ? 'Proposed by the ClosedLoop agent (Rovo) and confirmed by the person who asked.' : 'Recorded on the CAPA.'));
  } else {
    out.push(p('No root cause was recorded.'));
  }

  out.push(h(2, 'SOP versions before and after'));
  if (c.sopChanges.length) {
    out.push(table(['SOP', 'Version before', 'Version after', 'Step', 'Before', 'After', 'Published', 'Approved by'],
      c.sopChanges.map((s) => [s.sopCode, s.baseVersion ? `v${s.baseVersion}` : '–', s.newVersion ? `v${s.newVersion}` : '–', s.stepNo,
        s.before ?? '(new step)', s.after, s.publishedOn, s.history ? 'before ClosedLoop (plant history)' : s.decidedBy ? 'see below' : '–'])));
    const approvers = c.sopChanges.filter((s) => !s.history && s.decidedBy);
    for (const s of approvers) out.push(`<p>${esc(`${s.sopCode} v${s.newVersion} approved by `)}${mention(s.decidedBy)}.</p>`);
  } else {
    out.push(p('No SOP change is recorded for this CAPA.'));
  }

  out.push(h(2, 'Training records'));
  if (c.training.length) {
    for (const t of c.training) {
      out.push(p(`${t.sopCode} v${t.version}, shift ${t.shift}: ${t.records.length} training records; ${t.active} operators active on the roster.`));
      if (t.records.length) out.push(table(['Operator id', 'Trained on'], t.records.map((r) => [r.operatorId, r.completedOn])));
    }
  } else {
    out.push(p('No training records on the new SOP version.'));
  }

  out.push(h(2, 'Every verdict'));
  if (c.verdicts.length) {
    out.push(table(['Day', 'As of', 'Clock started', 'Parts made', 'Defects', 'Rate', 'Upper 95%', 'p-value', 'Verdict'],
      c.verdicts.map((v) => [v.checkpoint, `${v.asOf}${v.simulated ? ' (simulated)' : ''}`, v.effectiveDate, int(v.n1), int(v.x1), pct(v.p1), pct(v.upper95), num4(v.pValue), VERDICT_TEXT[v.verdict] ?? v.verdict])));
    for (const v of c.verdicts.filter((x) => x.note)) out.push(p(`Day ${v.checkpoint} (${v.asOf}): ${v.note}`));
  } else {
    out.push(p('No verdict yet: the data has not been checked at day 30, 60 or 90.'));
  }

  out.push(h(2, 'Final decision'));
  out.push(c.basis === 'MANAGER'
    ? `<p><strong>Closed without proof</strong> on ${esc(c.decidedOn)} by ${mention(c.decidedBy)}. Reason: ${esc(c.reason)}</p>`
    : p(`FIXED on ${c.decidedOn}: day ${last?.checkpoint ?? 90}, ${int(last?.x1)} defects in ${int(last?.n1)} parts (${pct(last?.p1)}) against ${pct(p0)} before the spike. Closed by ClosedLoop.`));
  out.push(p('Written by ClosedLoop from its own records (the CAPA, its verdicts, the SOP changes and the training records). Edit nothing here: a new closure writes a new pack.'));
  return out.join('');
}
