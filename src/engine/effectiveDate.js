// Effective date E (guide part 4): the later of
//   (a) the date the approved SOP version was published, and
//   (b) the date training coverage of the affected operators reached 90%.
// The verification clock starts at E. Pure JavaScript: no Forge imports.
//
// "Unknown is not zero": an operator with no training record is not counted as trained, and the
// date waits. If coverage has not reached the threshold, or there is no SOP date or no affected
// operator, E is null (unknown): the CAPA keeps waiting rather than starting its clock on a guess.

/** Normalises a Date or an ISO string to 'YYYY-MM-DD' (UTC). */
export function toDay(d) {
  if (d === null || d === undefined || d === '') return null;
  if (d instanceof Date) return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/**
 * The day training coverage first reached thresholdPct of the affected operators, or null.
 * @param {string[]} affectedOperatorIds  operators on the affected station/shifts (roster)
 * @param {Array<{operatorId: string, completedAt: string|Date|null}>} trainingRecords
 *   only completed training counts; a record without completedAt is not complete
 * @param {number} thresholdPct  integer percent, default 90 (integer maths avoids 0.9 * 70 = 63.000...1)
 */
export function coverageDate(affectedOperatorIds, trainingRecords, thresholdPct = 90) {
  const affected = new Set(affectedOperatorIds);
  if (affected.size === 0) return null;
  const required = Math.ceil((affected.size * thresholdPct) / 100);

  // Earliest completion per affected operator.
  const firstDone = new Map();
  for (const rec of trainingRecords || []) {
    if (!affected.has(rec.operatorId)) continue;
    const day = toDay(rec.completedAt);
    if (!day) continue;
    const prev = firstDone.get(rec.operatorId);
    if (!prev || day < prev) firstDone.set(rec.operatorId, day);
  }
  if (firstDone.size < required) return null;
  const days = [...firstDone.values()].sort();
  return days[required - 1];
}

/**
 * E = later of the SOP publish day and the 90% coverage day; null if either is unknown.
 * @param {{ sopPublishedAt: string|Date|null, affectedOperatorIds: string[],
 *   trainingRecords: Array<{operatorId: string, completedAt: string|Date|null}>,
 *   thresholdPct?: number }} input
 * @returns {string|null} 'YYYY-MM-DD'
 */
export function effectiveDate({ sopPublishedAt, affectedOperatorIds, trainingRecords, thresholdPct = 90 }) {
  const sopDay = toDay(sopPublishedAt);
  const covDay = coverageDate(affectedOperatorIds, trainingRecords, thresholdPct);
  if (!sopDay || !covDay) return null;
  return sopDay > covDay ? sopDay : covDay;
}
