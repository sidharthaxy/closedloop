// The shift brief (guide 6.3): one printable page, in English or Hindi. What changed, why (with the
// numbers), which step, who must be trained (counts per shift, never names), and a sign-off table.
// The published brief (bilingualBrief) shows English, the Hindi in a collapsed expand section, and
// one sign-off table with two-language headers.
// Pure: returns Confluence storage format. The SOP wording is quoted as approved (not translated).

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const p = (s) => `<p>${esc(s)}</p>`;
const h = (n, s) => `<h${n}>${esc(s)}</h${n}>`;
const row = (cells, head = false) => `<tr>${cells.map((c) => (head ? `<th><p>${esc(c)}</p></th>` : `<td><p>${esc(c)}</p></td>`)).join('')}</tr>`;
const table = (head, rows) => `<table><tbody>${row(head, true)}${rows.map((r) => row(r)).join('')}</tbody></table>`;

export const BRIEF_LANGUAGES = Object.freeze(['en', 'hi']);

const T = {
  en: {
    title: (c) => `Shift brief · ${c.capaKey} · ${c.sopCode} step ${c.stepNo}`,
    draftNote: (s) => (s === 'APPROVED' ? 'This change is approved.' : 'Draft: this SOP change is waiting for approval. Do not use it on the line yet.'),
    what: 'What changed', why: 'Why', step: 'Which step', who: 'Who must be trained', sign: 'Sign-off',
    before: 'Before', after: 'After', newStep: '(new step)',
    whyText: (c) => `${c.where}, shift ${c.shift}: ${c.spike} bad parts per 100 parts made in weeks ${c.spikeWeeks}, against a normal ${c.normal} per 100 (${c.times}).`,
    reason: 'Reason for the change',
    whoHead: ['Shift', 'Operators on the roster', 'Trained on this version', 'Still to train'],
    signHead: ['Operator ID', 'Trained on (date)', 'Trainer', 'Supervisor initials'],
    footer: 'Prepared by the ClosedLoop agent. A person approves the SOP change; ClosedLoop checks the defect data at day 30, 60 and 90.',
  },
  hi: {
    title: (c) => `शिफ्ट ब्रीफ · ${c.capaKey} · ${c.sopCode} चरण ${c.stepNo}`,
    draftNote: (s) => (s === 'APPROVED' ? 'यह बदलाव स्वीकृत है।' : 'ड्राफ्ट: यह SOP बदलाव अभी स्वीकृति की प्रतीक्षा में है। इसे अभी लाइन पर लागू न करें।'),
    what: 'क्या बदला', why: 'क्यों', step: 'कौन सा चरण', who: 'किसे प्रशिक्षण चाहिए', sign: 'हस्ताक्षर',
    before: 'पहले', after: 'अब', newStep: '(नया चरण)',
    whyText: (c) => `${c.where}, शिफ्ट ${c.shift}: सप्ताह ${c.spikeWeeks} में हर 100 बने पार्ट्स में ${c.spike} खराब पार्ट्स, जबकि सामान्य दर 100 में ${c.normal} है (${c.times})।`,
    reason: 'बदलाव का कारण',
    whoHead: ['शिफ्ट', 'रोस्टर पर ऑपरेटर', 'इस संस्करण पर प्रशिक्षित', 'प्रशिक्षण बाकी'],
    signHead: ['ऑपरेटर ID', 'प्रशिक्षण की तारीख', 'प्रशिक्षक', 'सुपरवाइज़र के आद्याक्षर'],
    footer: 'ClosedLoop एजेंट द्वारा तैयार। SOP बदलाव को एक व्यक्ति स्वीकृत करता है; ClosedLoop दिन 30, 60 और 90 पर दोष डेटा की जाँच करता है। (SOP का पाठ स्वीकृत अंग्रेज़ी रूप में है।)',
  },
};

/**
 * @param c { capaKey, sopCode, stepNo, status, where, shift, spike, normal, times, spikeWeeks,
 *            before, after, reason, reasonHi?, coverage: [{ shift, activeOperators, trained }] }
 */
/** Sign-off rows: approved briefs list the operator ids still to train (ids assign training; never names). */
function signRows(c) {
  return c.signOff?.length
    ? c.signOff.map((o) => [o.shift ? `${o.operatorId} (${o.shift})` : o.operatorId, '', '', ''])
    : Array.from({ length: Math.min(12, Math.max(4, ...c.coverage.map((x) => x.activeOperators - x.trained))) }, () => ['', '', '', '']);
}

/**
 * The reason line. Hindi uses the agent's own Hindi wording (reasonHi) when it gave one; otherwise it
 * shows the English reason, labelled "(English)", rather than mixing languages silently.
 */
function reasonLine(c, t, language) {
  if (language !== 'hi') return `${t.reason}: ${c.reason}`;
  const hi = String(c.reasonHi ?? '').trim();
  return hi ? `${t.reason}: ${hi}` : `${t.reason} (English): ${c.reason}`;
}

/** Everything but the sign-off table, in one language. */
function briefBody(c, t, language) {
  return [
    p(t.draftNote(c.status)),
    h(2, t.what),
    table([t.before, t.after], [[c.before ?? t.newStep, c.after]]),
    h(2, t.why),
    p(t.whyText(c)),
    p(reasonLine(c, t, language)),
    h(2, t.step),
    p(`${c.sopCode}, ${language === 'hi' ? 'चरण' : 'step'} ${c.stepNo}`),
    h(2, t.who),
    table(t.whoHead, c.coverage.map((x) => [x.shift, String(x.activeOperators), String(x.trained), String(Math.max(0, x.activeOperators - x.trained))])),
  ].join('');
}

export function briefStorage(c, language = 'en') {
  const t = T[language] ?? T.en;
  return {
    title: t.title(c),
    storage: [
      briefBody(c, t, language),
      h(2, t.sign),
      table(t.signHead, signRows(c)),
      p(t.footer),
    ].join(''),
  };
}

/** A Confluence expand section (collapsed until clicked). */
const expand = (title, body) => '<ac:structured-macro ac:name="expand">'
  + `<ac:parameter ac:name="title">${esc(title)}</ac:parameter><ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;

export const HINDI_SECTION_TITLE = 'हिन्दी (Hindi)';

/**
 * The published brief after a person approved the change, on one page under "Shift briefs":
 * English first; the same brief in Hindi in an expand section "हिन्दी (Hindi)"; then one sign-off
 * table with two-language headers, so the shift signs in one place. c as for briefStorage, plus
 * version (the new SOP version) and signOff [{ shift, operatorId }].
 */
export function bilingualBrief(c) {
  const sop = c.version ? `${c.sopCode} v${c.version}` : c.sopCode;
  const cc = { ...c, sopCode: sop, status: 'APPROVED' };
  const both = (en, hi) => `${en} / ${hi}`;
  return {
    title: `Shift brief · ${c.capaKey} · ${sop} step ${c.stepNo}`,
    storage: [
      briefBody(cc, T.en, 'en'),
      expand(HINDI_SECTION_TITLE, `${briefBody(cc, T.hi, 'hi')}${p(T.hi.footer)}`),
      h(2, both(T.en.sign, T.hi.sign)),
      table(T.en.signHead.map((x, i) => both(x, T.hi.signHead[i])), signRows(cc)),
      p(T.en.footer),
    ].join(''),
  };
}
