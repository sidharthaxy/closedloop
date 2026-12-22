// The Overview's plant-wide trend: bad parts per 100 parts made, per week, for each production line
// and for the whole plant, with a marker where ClosedLoop opened a CAPA (the week its spike started)
// and where it proved a fix (the week it closed FIXED). Pure: rows come from plantWeekly(asOf), so
// nothing after the working date is ever in them; markers after asOf are dropped here too.

import { stationLabel } from './present.js';

const GONE = new Set(['UNDONE', 'DELETED']);

/** 100 × defects / parts to two decimals, or null for a week with no parts. */
export const ratePer100 = (defects, parts) => (parts > 0 ? Math.round((10000 * defects) / parts) / 100 : null);

/** The last week on or before date, as an index into weeks (sorted), or -1. */
function weekIndexOf(weeks, date) {
  let at = -1;
  for (let i = 0; i < weeks.length && weeks[i] <= date; i += 1) at = i;
  return at;
}

/**
 * rows: [{ week, line, parts, defects }]; capas: loadCapas() rows; asOf: the working date.
 * Returns { weeks, lines: [{ id, rates }], plant, markers: [{ kind, week, index, key, station }] },
 * where rates and plant line up with weeks (null where nothing was made).
 */
export function plantTrend({ rows = [], capas = [], asOf }) {
  const kept = rows.filter((r) => r.week && (!asOf || r.week <= asOf));
  const weeks = [...new Set(kept.map((r) => r.week))].sort();
  const at = new Map(weeks.map((w, i) => [w, i]));
  const ids = [...new Set(kept.map((r) => String(r.line)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const sums = new Map(ids.map((id) => [id, weeks.map(() => ({ parts: 0, defects: 0 }))]));
  const plantSums = weeks.map(() => ({ parts: 0, defects: 0 }));
  for (const r of kept) {
    const i = at.get(r.week);
    for (const cell of [sums.get(String(r.line))[i], plantSums[i]]) {
      cell.parts += Number(r.parts) || 0;
      cell.defects += Number(r.defects) || 0;
    }
  }
  const lines = ids.map((id) => ({ id, rates: sums.get(id).map((c) => ratePer100(c.defects, c.parts)) }));
  const plant = plantSums.map((c) => ratePer100(c.defects, c.parts));

  const markers = [];
  const add = (kind, date, c) => {
    if (!date || (asOf && date > asOf)) return;
    const index = weekIndexOf(weeks, date);
    if (index < 0) return;
    markers.push({ kind, week: weeks[index], index, key: c.issueKey, station: stationLabel(c.stationCode ?? c.stationId) });
  };
  for (const c of capas.filter((x) => !GONE.has(x.stage))) {
    add('detected', c.spikeStart, c);
    if (c.outcome === 'FIXED') add('fixed', c.closedOn, c);
  }
  markers.sort((a, b) => a.index - b.index || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.key < b.key ? -1 : 1));
  return { weeks, lines, plant, markers };
}
