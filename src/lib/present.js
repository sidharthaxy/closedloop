// What the pages say (UI redesign): the plain sentences, stages and badges the dashboard, the Demo
// tab and the CAPA panel show. Pure: the resolvers pass in rows from the database, so the wording
// is unit-tested and the same everywhere. Never names, only station codes and operator counts.

const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2027-03-05' -> '5 Mar 2027' (same format as the pages). */
const longDate = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** "L2_S32" -> "Line 2 · Station 32" (codes that do not follow the pattern are shown as they are). */
export function stationLabel(code) {
  const m = /^L(\w+?)_S(\w+)$/.exec(code ?? '');
  return m ? `Line ${m[1]} · Station ${m[2]}` : (code ?? 'Unknown station');
}

/** "TORQUE_LOW" -> "Torque low"; QC_FAIL is every defect of a station without a breakdown. */
export function defectLabel(code) {
  if (!code || code === '*') return 'All defects';
  if (code === 'QC_FAIL') return 'Failed QC';
  const s = code.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** ISO 8601 week number of a date. */
export function isoWeek(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7; // Monday 0
  d.setUTCDate(d.getUTCDate() - day + 3); // Thursday of this week
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d - firstThursday) / DAY_MS - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
}

/** A rate as "2.8 per 100" (two decimals under 1). */
export function per100(rate) {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return null;
  const v = rate * 100;
  return v < 1 ? v.toFixed(2) : v.toFixed(1);
}

/** "3×", "4.8×": how many times the normal rate. */
export function timesNormal(ps, p0) {
  if (!p0 || ps === null || ps === undefined) return null;
  const r = ps / p0;
  return `${r >= 10 ? Math.round(r) : Number(r.toFixed(1))}×`;
}

const ROOT_CAUSE = { OPERATOR_ERROR: 'operator error', HUMAN_ERROR: 'human error' };

// ---------- stages ----------

export const STAGES = Object.freeze([
  { id: 'DETECTED', label: 'Detected', hint: 'New spikes found' },
  { id: 'INVESTIGATING', label: 'Investigating', hint: 'Finding the real cause' },
  { id: 'FIXING', label: 'Fixing', hint: 'SOP change and training' },
  { id: 'PROVING', label: 'Proving', hint: 'Checked at day 30, 60, 90' },
  { id: 'CLOSED', label: 'Closed', hint: 'Fix proven by data' },
  { id: 'MANAGER', label: 'Needs a manager', hint: 'Reopened twice, or no answer by day 120' },
]);

/**
 * Where a CAPA stands, in the words of the pages. sopChanges: this CAPA's SOP changes (any status).
 * Returns a STAGES id, or null for CAPAs that no longer count (import undone, deleted in Jira).
 */
export function problemStage(capa, sopChanges = [], proposed = false) {
  if (capa.stage === 'UNDONE' || capa.stage === 'DELETED') return null;
  if (capa.stage === 'ESCALATED' || capa.escalated) return 'MANAGER';
  if (capa.stage === 'CLOSED') return 'CLOSED';
  if (capa.effectiveDate || capa.stage === 'VERIFY' || capa.stage === 'WAIT') return 'PROVING';
  // Fixing: a person approved and published an SOP change since the last reopen. A draft, a rejected
  // or stale draft, or the agent's proposal is still investigating.
  const approved = sopChanges.filter((c) => c.status === 'APPROVED' && (!capa.lastReopenOn || !c.publishedOn || c.publishedOn > capa.lastReopenOn));
  if (approved.length) return 'FIXING';
  if (capa.stage === 'CLOSED_MANUAL') return 'PROVING';
  const working = sopChanges.some((c) => ['DRAFT', 'PENDING', 'PUBLISHING', 'REJECTED', 'STALE'].includes(c.status));
  if (capa.rootCauseCategory || capa.reopenCount > 0 || working || proposed) return 'INVESTIGATING';
  return 'DETECTED';
}

/** The 5-step progress on the CAPA panel (the manager step is shown as a badge, not a step). */
export const PROGRESS_STEPS = Object.freeze(['Detected', 'Investigating', 'Fixing', 'Proving', 'Closed']);
export function progressIndex(stageId) {
  return { DETECTED: 0, INVESTIGATING: 1, FIXING: 2, PROVING: 3, CLOSED: 4, MANAGER: 3 }[stageId] ?? 0;
}

// ---------- the problem headline ----------

/** "Line 2 · Station 32 is making 3× more bad parts than normal" and its sub-line. */
export function headline(capa) {
  const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
  const times = timesNormal(capa.ps, p0);
  const where = stationLabel(capa.stationCode);
  return {
    title: times ? `${where} is making ${times} more bad parts than normal` : `${where} is making more bad parts than normal`,
    sub: [defectLabel(capa.defectCode), capa.shift ? `Shift ${capa.shift}` : null, capa.spikeStart ? `since week ${isoWeek(capa.spikeStart)}` : null]
      .filter(Boolean).join(' · '),
  };
}

// ---------- verdict words ----------

const VERDICT_BADGE = {
  NONE: { text: 'Waiting', appearance: 'default' },
  NOT_ENOUGH_DATA: { text: 'Not enough data', appearance: 'default' },
  HOLDING: { text: 'Holding', appearance: 'moved' },
  INCONCLUSIVE: { text: 'Inconclusive', appearance: 'moved' },
  NOT_FIXED: { text: 'Not fixed', appearance: 'removed' },
  FIXED: { text: 'Fixed', appearance: 'success' },
};
export const verdictBadge = (verdict) => VERDICT_BADGE[verdict ?? 'NONE'] ?? { text: verdict, appearance: 'default' };

/**
 * One line on the Demo tab and the panel: what the latest check says and what happens next.
 * last: the latest verdict of the current clock, or null.
 */
const VERDICT_WORD = { NOT_FIXED: 'Not fixed', INCONCLUSIVE: 'Not clear', NOT_ENOUGH_DATA: 'Not enough data', HOLDING: 'Holding' };

export function verdictSentence(capa, last) {
  if (!capa.effectiveDate && !last) {
    return capa.eReason ? `The clock has not started: ${capa.eReason}` : 'The clock starts when the new SOP is live and 90% of the shift is trained.';
  }
  if (!last) return 'No check yet. The first one is at day 30.';
  // A manager closed it without proof after its latest check (M9).
  if (capa.stage === 'CLOSED_MANUAL' && capa.closedOn && capa.closedOn >= last.asOf && last.verdict !== 'FIXED') {
    return `Closed without proof by a manager on ${capa.closedOn}, after a ${VERDICT_WORD[last.verdict] ?? last.verdict} check at day ${last.checkpoint}.`;
  }
  const next = { 30: 60, 60: 90, 90: 120 }[last.checkpoint];
  switch (last.verdict) {
    case 'HOLDING': return `Close to normal so far. Next check at day ${next}.`;
    case 'INCONCLUSIVE':
      return next ? `Not clearly back to normal. Checking again at day ${next}.` : 'Still not clearly back to normal at day 120. A manager decides.';
    case 'NOT_ENOUGH_DATA':
      return next ? `Not enough parts made yet to judge. Checking again at day ${next}.` : 'Still not enough parts made at day 120. A manager decides.';
    case 'NOT_FIXED':
      return capa.escalated || capa.stage === 'ESCALATED'
        ? `Still above normal at day ${last.checkpoint}, a second time. A manager decides.`
        : `Still above normal at day ${last.checkpoint}. Reopened automatically for a new cause.`;
    case 'FIXED': return `Bad parts back to normal at day ${last.checkpoint}. Closed.`;
    default: return last.note ?? '';
  }
}

/**
 * The Problems row and Demo card line: the CAPA's latest event. After a reopen the latest check is
 * the old clock's Not fixed until a new fix goes live, so a CAPA that has moved on since (a new SOP
 * change drafted or approved) says that instead of repeating the reopen.
 * stage: problemStage(); changes: this CAPA's SOP changes (any status).
 */
export function problemSentence(capa, last, stage, changes = []) {
  const afterReopen = Number(capa.reopenCount ?? 0) > 0 && !capa.effectiveDate && last && stage !== 'MANAGER' && capa.stage !== 'CLOSED_MANUAL';
  if (!afterReopen) return verdictSentence(capa, last);
  if (stage === 'FIXING') return 'SOP change approved after reopening. Training under way.';
  const since = changes.filter((c) => !capa.lastReopenOn || !c.draftedAt || c.draftedAt.slice(0, 10) >= capa.lastReopenOn);
  if (since.some((c) => c.status === 'PUBLISHING')) return 'New SOP change being published after reopening.';
  if (since.some((c) => c.status === 'DRAFT' || c.status === 'PENDING')) return 'New SOP change drafted after reopening. Waiting for approval.';
  return verdictSentence(capa, last);
}

/** "closed as “operator error”" when the CAPA was closed by hand with a person-blaming cause. */
export function blameNote(capa) {
  const cause = ROOT_CAUSE[capa.rootCauseCategory];
  return cause ? `closed as “${cause}”` : null;
}

// ---------- Overview tab ----------

/**
 * The Overview tab from the database rows.
 * @param capas    capas rows (loadCapas)
 * @param verdicts all verdicts, newest first
 * @param sopChanges [{ capaKey, status, publishedOn }]
 * @param asOf     the working date
 */
export function overview({ capas, verdicts, sopChanges, asOf }) {
  const changesOf = (key) => sopChanges.filter((c) => c.capaKey === key);
  const lastOf = (key) => verdicts.find((v) => v.capaKey === key) ?? null;
  const rows = capas.map((c) => ({ capa: c, stage: problemStage(c, changesOf(c.issueKey)), last: lastOf(c.issueKey) }))
    .filter((r) => r.stage);
  const counts = Object.fromEntries(STAGES.map((s) => [s.id, rows.filter((r) => r.stage === s.id).length]));

  const attention = [];
  for (const r of rows) {
    const c = r.capa;
    const h = headline(c);
    if (r.stage === 'MANAGER') {
      attention.push({
        kind: 'MANAGER', badge: 'NEEDS A MANAGER', appearance: 'removed', key: c.issueKey, title: `${stationLabel(c.stationCode)} needs a manager's decision`,
        sub: `${c.issueKey}: ${verdictSentence(c, r.last)}`, action: 'Open', order: 0,
      });
    } else if (c.reopenCount > 0 && r.stage === 'INVESTIGATING') {
      const cause = ROOT_CAUSE[c.rootCauseCategory];
      const at = r.last?.verdict === 'NOT_FIXED' ? ` at the day ${r.last.checkpoint} check` : '';
      attention.push({
        kind: 'REOPENED', badge: 'REOPENED', appearance: 'removed', key: c.issueKey,
        title: `An old fix did not hold: ${stationLabel(c.stationCode)} is back above normal`,
        sub: `${cause ? `It was closed as “${cause}”. ` : ''}ClosedLoop reopened ${c.issueKey}${at}.`, action: 'Open', order: 1,
      });
    } else if (r.stage === 'DETECTED') {
      attention.push({
        kind: 'NEW', badge: 'NEW SPIKE', appearance: 'removed', key: c.issueKey, title: h.title,
        sub: `${h.sub} · ${c.issueKey} opened automatically`, action: 'Investigate', order: 2, spikeStart: c.spikeStart,
      });
    }
  }
  for (const ch of sopChanges.filter((x) => x.status === 'PENDING' || x.status === 'DRAFT')) {
    attention.push({
      kind: 'APPROVAL', badge: 'WAITING FOR APPROVAL', appearance: 'moved', key: ch.capaKey,
      title: `A change to SOP step ${ch.stepNo ?? ''} is ready for your review`.replace('  ', ' '),
      sub: `Drafted for ${ch.capaKey} · training starts once it is approved`, action: 'Review', order: 3,
    });
  }
  attention.sort((a, b) => a.order - b.order || String(b.spikeStart ?? '').localeCompare(String(a.spikeStart ?? '')));

  // Fixes that held: CAPAs proven fixed, against CAPAs whose fix failed a check (NOT_FIXED at least once).
  const failedKeys = new Set(verdicts.filter((v) => v.verdict === 'NOT_FIXED').map((v) => v.capaKey));
  const held = rows.filter((r) => r.capa.outcome === 'FIXED' && !failedKeys.has(r.capa.issueKey)).length;
  const failed = rows.filter((r) => failedKeys.has(r.capa.issueKey));
  const blamed = failed.filter((r) => ROOT_CAUSE[r.capa.rootCauseCategory]).length;
  let heldNote = null;
  if (failed.length && blamed === failed.length) heldNote = failed.length === 1 ? 'The fix that failed blamed “operator error”.' : `All ${failed.length} fixes that failed blamed “operator error”.`;
  else if (blamed) heldNote = `${blamed} of the ${failed.length} fixes that failed blamed “operator error”.`;

  // The chart follows the newest spike that needs attention, else the newest CAPA.
  const focus = attention.find((a) => a.kind === 'NEW') ?? attention[0] ?? null;
  const chartCapa = focus ? capas.find((c) => c.issueKey === focus.key) : [...rows].sort((a, b) => String(b.capa.spikeStart).localeCompare(String(a.capa.spikeStart)))[0]?.capa;

  return {
    asOf,
    stages: STAGES.map((s) => ({ ...s, count: counts[s.id] })),
    attention: attention.map(({ order, spikeStart, ...a }) => a),
    fixes: { held, total: held + failed.length, failed: failed.length, note: heldNote },
    chartKey: chartCapa?.issueKey ?? null,
  };
}

/**
 * The chart on the Overview tab: weekly rate of the CAPA's defect code at its station and shift,
 * with the p-chart band (p0 ± 3σ for each week's parts) from the CAPA's baseline.
 * rows: [{ weekStart, parts, defects }] of that series, up to the working date.
 */
export function rateChart(capa, rows, weeks = 12) {
  const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
  const shown = rows.filter((r) => r.parts > 0).slice(-weeks);
  return {
    title: `Bad parts per 100 parts · ${stationLabel(capa.stationCode)}`,
    sub: `${defectLabel(capa.defectCode)} · Shift ${capa.shift}`,
    p0,
    points: shown.map((r) => {
      const rate = r.defects / r.parts;
      const sigma = p0 === null ? null : Math.sqrt((p0 * (1 - p0)) / r.parts);
      const upper = sigma === null ? null : p0 + 3 * sigma;
      return {
        week: r.weekStart, label: `Wk ${isoWeek(r.weekStart)}`, rate, lower: sigma === null ? null : Math.max(0, p0 - 3 * sigma), upper,
        outside: upper !== null && rate > upper,
      };
    }),
  };
}

// ---------- Demo tab ----------

const HUMAN_CAUSES = new Set(['OPERATOR_ERROR', 'HUMAN_ERROR']);

/**
 * The 6 steps of the demo story, each done or not from what is stored: the demo factory's state
 * and the story CAPA it opened (L2_S32 shift B).
 * facts: { factory (demo state or null), capas, verdicts, sopChanges, proposals (of the story CAPA) }
 */
export function demoSteps({ factory, capas, verdicts, sopChanges, proposals = [] }) {
  const loaded = factory?.status === 'DONE';
  const story = loaded ? capas.find((c) => c.issueKey === factory.storyKey && c.stage !== 'UNDONE' && c.stage !== 'DELETED') ?? null : null;
  const key = story?.issueKey ?? null;
  const mine = (list) => (key ? list.filter((x) => x.capaKey === key) : []);
  const systemic = Boolean(story) && (proposals.some((p) => !HUMAN_CAUSES.has(p.category))
    || Boolean(story.rootCauseCategory && !HUMAN_CAUSES.has(story.rootCauseCategory)));
  const steps = [
    { title: 'Load the demo factory', sub: 'Line data, SOPs, roster, training and 16 past CAPAs', done: loaded },
    { title: 'See the spike', sub: story ? `${key} opened by itself: Line 2 · Station 32, shift B` : 'Line 2 · Station 32, shift B opens a CAPA by itself', done: Boolean(story), key },
    { title: 'Ask the agent why', sub: 'In Rovo Chat. Try telling it “operator error”.', done: systemic },
    { title: 'Approve the SOP change', sub: 'On the CAPA. Training tasks follow.', done: mine(sopChanges).some((c) => c.status === 'APPROVED') },
    { title: 'Move time forward', sub: 'Use the slider to run the day 30, 60 and 90 checks', done: mine(verdicts).length > 0 },
    { title: 'See the proof', sub: 'Scorecard and the audit pack in Confluence', done: story?.outcome === 'FIXED' },
  ];
  const current = steps.findIndex((s) => !s.done);
  return steps.map((s, i) => ({ ...s, n: i + 1, current: i === current }));
}

/**
 * The CAPA cards next to the slider: every CAPA that is being proven or was proven, with what the
 * latest check said. lastVerdicts: Map(key -> latest verdict of its current clock).
 * Only the current demo batch (demoBatchId) and real CAPAs still open: never an earlier demo batch,
 * nor a real CAPA already closed (an old fixture closed by an earlier slider run).
 */
const CLOSED_STAGES = new Set(['CLOSED', 'CLOSED_MANUAL']);
export function onSliderBoard(c, demoBatchId = null) {
  if (c.demo) return Boolean(demoBatchId) && c.batchId === demoBatchId;
  return !CLOSED_STAGES.has(c.stage);
}

export function demoCards(capas, lastVerdicts, today = null, { demoBatchId = null, sopChanges = [] } = {}) {
  return capas
    .filter((c) => c.effectiveDate || lastVerdicts.get(c.issueKey) || ['VERIFY', 'WAIT', 'CLOSED_MANUAL'].includes(c.stage))
    .filter((c) => c.stage !== 'UNDONE' && c.stage !== 'DELETED')
    .filter((c) => onSliderBoard(c, demoBatchId))
    // Proven and closed before today (the plant's history): on the scorecard, not next to the slider.
    .filter((c) => !(today && c.stage === 'CLOSED' && c.closedOn && c.closedOn < today))
    .map((c) => {
      const last = lastVerdicts.get(c.issueKey) ?? null;
      const badge = !c.effectiveDate && !last ? { text: 'Clock not started', appearance: 'default' } : verdictBadge(last?.verdict);
      return {
        key: c.issueKey, where: stationLabel(c.stationCode), note: blameNote(c),
        text: (() => {
          const mine = sopChanges.filter((s) => s.capaKey === c.issueKey);
          return problemSentence(c, last, problemStage(c, mine), mine);
        })(), badge, effectiveDate: c.effectiveDate,
      };
    })
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * The date the slider counts from ("day N after the fix"): the latest effective date of a CAPA
 * still on the board, including clocks that a reopen has since stopped (from their verdicts), so
 * the origin does not move when a CAPA reopens. Today when no fix has gone live.
 */
export function sliderOrigin(capas, verdicts, today) {
  const live = new Set(capas.filter((c) => c.stage !== 'UNDONE' && c.stage !== 'DELETED').map((c) => c.issueKey));
  const dates = [
    ...capas.filter((c) => live.has(c.issueKey) && c.effectiveDate).map((c) => c.effectiveDate),
    ...verdicts.filter((v) => live.has(v.capaKey) && v.effectiveDate).map((v) => v.effectiveDate),
  ].sort();
  return dates.length ? dates[dates.length - 1] : today;
}

// ---------- CAPA panel ----------

/**
 * The CAPA panel on a ticket.
 * @param verdicts   this CAPA's verdicts, oldest first
 * @param sopChanges this CAPA's SOP changes (any status), oldest first
 * @param coverage   [{ shift, active, trained }] at the CAPA's station for the SOP version in use
 * @param cfg        verdict settings { minExpected, margin, alpha, alphaEarly }
 */
const failedChange = (capa, change) => Boolean(capa.lastReopenOn && change.publishedOn && change.publishedOn <= capa.lastReopenOn);

export function capaPanel({ capa, verdicts, sopChanges, coverage, cfg, rules = [], proposal = null, coverageOf = null }) {
  const stage = problemStage(capa, sopChanges, Boolean(proposal)) ?? 'CLOSED';
  const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
  const clock = verdicts.filter((v) => capa.effectiveDate && v.effectiveDate === capa.effectiveDate);
  const latest = verdicts[verdicts.length - 1] ?? null;
  const last = clock[clock.length - 1] ?? null;
  const shownChanges = sopChanges.filter((c) => c.status !== 'SUPERSEDED');
  const change = shownChanges[shownChanges.length - 1] ?? null;
  const spikeWeeks = capa.spikeStart
    ? (capa.spikeEnd && capa.spikeEnd !== capa.spikeStart ? `Weeks ${isoWeek(capa.spikeStart)} to ${isoWeek(capa.spikeEnd)}` : `Week ${isoWeek(capa.spikeStart)}`)
    : null;
  const baseWeeks = capa.baselineStart ? `weeks ${isoWeek(capa.baselineStart)} to ${isoWeek(capa.baselineEnd)}` : null;
  const shown = last ?? (stage === 'CLOSED' || stage === 'MANAGER' || capa.reopenCount ? latest : null);

  const stageLozenge = {
    DETECTED: { text: 'Detected', appearance: 'new' },
    INVESTIGATING: { text: capa.reopenCount ? 'Reopened' : 'Investigating', appearance: capa.reopenCount ? 'removed' : 'inprogress' },
    FIXING: { text: 'Fixing', appearance: 'inprogress' },
    PROVING: { text: 'Proving', appearance: 'inprogress' },
    CLOSED: { text: capa.outcome === 'UNDONE' ? 'Import undone' : 'Closed', appearance: 'success' },
    MANAGER: { text: 'Needs a manager', appearance: 'removed' },
  }[stage];

  const days = [30, 60, 90].map((day) => {
    const v = clock.find((x) => x.checkpoint === day);
    const date = capa.effectiveDate ? addDays(capa.effectiveDate, day) : null;
    return {
      day,
      badge: verdictBadge(v?.verdict),
      text: v ? `${per100(v.p1)} per 100 parts` : date ? `On ${longDate(date)}` : 'Waiting',
      simulated: Boolean(v?.simulated),
    };
  });

  const coverageRows = coverage.map((c) => ({ ...c, pct: c.active ? Math.round((100 * c.trained) / c.active) : null }));
  const own = coverageRows.find((c) => c.shift === capa.shift);
  const approved = change?.status === 'APPROVED' && !(capa.lastReopenOn && change.publishedOn && change.publishedOn <= capa.lastReopenOn) ? change : null;
  const need = own ? Math.ceil((own.active * 90) / 100) : null;
  const sopName = coverageOf?.sopCode ? `${coverageOf.sopCode}${coverageOf.version ? ` v${coverageOf.version}` : ''}` : null;
  let trainingClock = null;
  if (approved && own) {
    trainingClock = capa.effectiveDate
      ? { started: true, text: `Shift ${own.shift} reached 90% on ${sopName}. The proof clock started on ${longDate(capa.effectiveDate)}.` }
      : own.trained >= need
        ? { started: false, waiting: true, text: `Shift ${own.shift} reached 90% on ${sopName}. Setting the effective date and the day 30, 60 and 90 check dates…` }
        : { started: false, text: `Shift ${own.shift}: ${own.trained} of ${own.active} trained on ${sopName}. ${need} needed (90%) to start the proof clock.` };
  }
  const agentCause = !capa.rootCauseCategory && proposal ? proposal : null;

  return {
    key: capa.issueKey,
    // Something a click started is still finishing in the background: the panel polls until it lands.
    waitingFor: trainingClock?.waiting ? 'effectiveDate' : change?.status === 'PUBLISHING' ? 'publishing' : null,
    stage, stageLozenge, progress: progressIndex(stage),
    // The investigation can be filled in on the panel (no Rovo) while the CAPA is open and has no change waiting.
    canInvestigate: (stage === 'DETECTED' || stage === 'INVESTIGATING') && !(change && ['DRAFT', 'PUBLISHING'].includes(change.status)),
    headline: headline(capa),
    numbers: {
      normal: { value: per100(p0), sub: '8 weeks before' },
      spike: { value: per100(capa.ps), sub: spikeWeeks },
      after: shown
        ? { value: per100(shown.p1), sub: `Day ${shown.checkpoint} check` }
        : { value: null, sub: capa.effectiveDate ? 'First check at day 30' : 'Starts when fix is live' },
    },
    cause: {
      text: capa.systemicCause ?? agentCause?.systemicCause ?? null,
      proposedBy: capa.rootCauseCategory
        ? (ROOT_CAUSE[capa.rootCauseCategory]
          ? `Closed by hand as “${ROOT_CAUSE[capa.rootCauseCategory]}”`
          : `Cause recorded as “${capa.rootCauseCategory.toLowerCase().replace(/_/g, ' ')}”`)
        : agentCause
          ? `Proposed by the ClosedLoop agent · ${agentCause.category.toLowerCase().replace(/_/g, ' ')}${ROOT_CAUSE[agentCause.category] ? '' : ', not “operator error”'}`
          : null,
      coverage: coverageRows,
      coverageNote: sopName
        ? `Trained on ${sopName}${coverageOf.isNew ? ', the new version' : ''}, from the training records.`
        : (coverageRows.length ? 'No training records for this station’s SOP yet.' : null),
      ownShift: own ?? null,
      // After approval: training is marked here, per shift, on the new version.
      training: approved ? {
        sop: sopName, required: need, threshold: 90, clock: trainingClock,
        shifts: coverageRows.map((r) => ({
          shift: r.shift, active: r.active, trained: r.trained, pct: r.pct, toTrain: r.toTrain ?? [],
          supervisor: r.supervisor ?? null, canMark: r.canMark !== false,
        })),
      } : null,
    },
    change: change ? {
      id: change.id ?? null,
      stepNo: change.stepNo, before: change.beforeText ?? null, after: change.afterText, reason: change.reason,
      status: change.status, sopCode: change.sopCode, version: change.newVersion, publishedOn: change.publishedOn,
      pageId: change.pageId && !['fixture', 'history'].includes(change.pageId) ? change.pageId : null,
      rejectReason: change.status === 'REJECTED' ? change.rejectReason ?? null : null,
      staleText: change.status === 'STALE' ? 'The SOP changed since this was drafted. Ask the agent to redraft.' : null,
      tasks: (change.followUp?.tasks ?? []).filter((x) => x.key).map((x) => {
        // Older follow-ups have only the note; the flag drives the panel's "Set one in Setup" link.
        const noSupervisor = !x.assignee && (x.noSupervisor ?? /^No supervisor/.test(x.note ?? ''));
        return { key: x.key, shift: x.shift, operators: x.operators, assignee: x.assignee ?? null, noSupervisor, note: noSupervisor ? null : x.note ?? null };
      }),
      brief: change.followUp?.brief ?? (change.briefPageId ? { id: change.briefPageId, title: 'Shift brief' } : null),
      followUpErrors: [
        ...(change.followUp?.errors ?? []),
        // Approved before ClosedLoop recorded the status move (6.0.x): Retry moves it, from To Do only.
        ...(change.status === 'APPROVED' && change.followUp && change.followUp.statusMoved === undefined && !failedChange(capa, change)
          ? ['Jira status may still be To Do: this change was approved before ClosedLoop recorded the move to In Progress. Retry moves it (only from To Do).'] : []),
      ],
      // A change published before the last reopen is the fix that did not hold.
      failed: Boolean(capa.lastReopenOn && change.publishedOn && change.publishedOn <= capa.lastReopenOn),
    } : null,
    proof: {
      days,
      sentence: verdictSentence(capa, last),
      note: `The clock starts when the new SOP is live and 90% of the affected operators are trained. Each check compares bad parts with the normal ${per100(p0) ?? '–'} per 100 parts.`,
      effectiveDate: capa.effectiveDate,
      eReason: capa.effectiveDate ? null : capa.eReason,
    },
    stats: [
      p0 !== null ? `Normal: ${capa.x0.toLocaleString('en-US')} bad of ${capa.n0.toLocaleString('en-US')} parts (${baseWeeks}, zero-output weeks skipped)` : null,
      capa.spikeN ? `Spike: ${capa.spikeX.toLocaleString('en-US')} bad of ${capa.spikeN.toLocaleString('en-US')} parts (${spikeWeeks?.toLowerCase()})` : null,
      rules.length ? `Rule: ${rules.join('; ')} of the p-chart` : null,
      ...verdicts.map((v) => `Day ${v.checkpoint}${v.simulated ? ' (simulated)' : ''}: ${v.x1.toLocaleString('en-US')} bad of ${v.n1.toLocaleString('en-US')} parts = ${per100(v.p1)} per 100 parts; `
        + `95% upper ${per100(v.upper95)}; p = ${v.pValue === null ? '–' : v.pValue < 0.0001 ? v.pValue.toExponential(1) : v.pValue.toFixed(4)} → ${verdictBadge(v.verdict).text}`),
      `Verdict rules: binomial test against the normal rate (alpha ${cfg.alphaEarly} before day 90, ${cfg.alpha} at day 90), 95% Wilson upper bound, margin ${cfg.margin}×, at least ${cfg.minExpected} expected defects`,
    ].filter(Boolean),
  };
}

export { addDays, daysBetween };
