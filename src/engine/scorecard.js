// The scorecard (M9): did the fixes hold? Pure, computed from the verdicts table every time (never
// from stored totals), so every number can name the CAPAs behind it.
//
// A fix attempt is one round of a CAPA that reached a final verdict:
//   held    a FIXED verdict (day 90 against the pre-spike baseline)
//   failed  a NOT_FIXED verdict (the CAPA reopened; its next round is a new attempt)
// The category of an attempt is the root cause of its round: the agent's latest proposal of that
// round, else (first round) the cause recorded on the CAPA. "Operator error" / "human error" attempts
// are kept apart from the systemic categories, as are operator-error closures still being checked.

import { CATEGORIES, isHumanCategory } from './rootCause.js';

const DAY_MS = 86_400_000;
const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const GONE = new Set(['UNDONE', 'DELETED']);

function categoryOf(capa, round, proposals) {
  const mine = proposals.filter((p) => p.capaKey === capa.issueKey && Number(p.round ?? 0) === round);
  if (mine.length) return mine[mine.length - 1].category;
  if (round === 0 && capa.rootCauseCategory) return capa.rootCauseCategory;
  return 'NOT_RECORDED';
}

/** Every final verdict as an attempt: [{ key, round, category, outcome: 'HELD'|'FAILED', on, days? }]. */
export function attempts({ capas = [], verdicts = [], proposals = [] }) {
  const out = [];
  for (const capa of capas.filter((c) => !GONE.has(c.stage))) {
    const mine = verdicts.filter((v) => v.capaKey === capa.issueKey)
      .sort((a, b) => (a.asOf === b.asOf ? a.checkpoint - b.checkpoint : a.asOf < b.asOf ? -1 : 1));
    let round = 0;
    for (const v of mine) {
      if (v.verdict !== 'FIXED' && v.verdict !== 'NOT_FIXED') continue;
      const category = categoryOf(capa, round, proposals);
      const a = { key: capa.issueKey, round, category, outcome: v.verdict === 'FIXED' ? 'HELD' : 'FAILED', on: v.asOf };
      // Detection: the end of the first spike week, when the CAPA was opened.
      if (a.outcome === 'HELD' && capa.spikeStart) a.days = days(addDays(capa.spikeStart, 6), v.asOf);
      out.push(a);
      if (v.verdict === 'NOT_FIXED') round += 1;
    }
  }
  return out;
}

const keysOf = (list) => [...new Set(list.map((a) => a.key))];

export function scorecardView({ capas = [], verdicts = [], proposals = [] }) {
  const all = attempts({ capas, verdicts, proposals });
  const held = all.filter((a) => a.outcome === 'HELD');
  const failed = all.filter((a) => a.outcome === 'FAILED');
  const human = all.filter((a) => isHumanCategory(a.category));
  const failedHuman = failed.filter((a) => isHumanCategory(a.category));

  const groups = new Map();
  for (const a of all.filter((x) => !isHumanCategory(x.category))) {
    if (!groups.has(a.category)) groups.set(a.category, []);
    groups.get(a.category).push(a);
  }
  const byCategory = [...groups.entries()].map(([category, list]) => ({
    category,
    label: category === 'NOT_RECORDED' ? 'No cause recorded' : CATEGORIES[category] ?? category,
    held: keysOf(list.filter((a) => a.outcome === 'HELD')),
    failed: keysOf(list.filter((a) => a.outcome === 'FAILED')),
  })).sort((a, b) => (b.held.length + b.failed.length) - (a.held.length + a.failed.length) || (a.label < b.label ? -1 : 1));

  // Operator-error closures: CAPAs closed (or decided) on "operator error", by what the data said since.
  const humanKeys = new Set(capas.filter((c) => !GONE.has(c.stage) && isHumanCategory(c.rootCauseCategory)).map((c) => c.issueKey));
  for (const a of human) humanKeys.add(a.key);
  const operatorError = {
    held: keysOf(human.filter((a) => a.outcome === 'HELD')),
    failed: keysOf(failedHuman),
    checking: [...humanKeys].filter((k) => !human.some((a) => a.key === k)),
  };

  const timed = held.filter((a) => Number.isFinite(a.days));
  const avgDays = timed.length ? Math.round(timed.reduce((s, a) => s + a.days, 0) / timed.length) : null;

  const total = held.length + failed.length;
  let sentence = total ? `${held.length} of ${total} fixes held.` : 'No fix has reached its day-90 check yet.';
  let note = null;
  if (failed.length && failedHuman.length === failed.length) {
    note = `${failed.length === 1 ? 'The fix that failed' : failed.length === 2 ? 'Both fixes that failed' : `All ${failed.length} fixes that failed`} blamed “operator error”.`;
  } else if (failedHuman.length) {
    note = `${failedHuman.length} of the ${failed.length} fixes that failed blamed “operator error”.`;
  }
  return {
    sentence, note,
    held: { count: held.length, keys: keysOf(held) },
    failed: { count: failed.length, keys: keysOf(failed) },
    byCategory,
    operatorError,
    avgDays: { value: avgDays, keys: keysOf(timed), basis: 'From the end of the first spike week (when the CAPA opened) to its FIXED verdict.' },
    attempts: all,
  };
}
