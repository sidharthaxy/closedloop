// M4 detection fixture, written to samples/ (git-ignored):
//
//   node scripts/make-m4-fixture.mjs
//
// m4_production.csv   line data (station_code, week_start, shift, parts, defects), 20 weeks
//                     2026-07-20 .. 2026-11-30, stations L2_S32 (shifts A, B) and L2_S40 (shift A)
// m4_defects.csv      the breakdown by defect code for L2_S32 (L2_S40 has none: all QC_FAIL)
// m4_week2_production.csv, m4_week2_defects.csv
//                     one more week (2026-12-07) with the L2_S32 shift B spike still there
//
// What detection must find (hand-checked, rates per part made):
// - L2_S32 shift B, week 2026-11-30: TORQUE_LOW 48 of 1,950 parts = 2.46% against a baseline of
//   80 / 15,600 = 0.513% (3σ limit 0.996%): rule WE1, 10.0 expected defects >= 5, so a CAPA. The
//   total rate (56 / 1,950 = 2.87% vs 0.923%) also fires and is driven by TORQUE_LOW: same CAPA.
// - L2_S40 shift A, week 2026-11-30: 7 of 120 parts = 5.83% against 1 / 120 = 0.833% (3σ limit
//   3.32%): rule WE1, but only 1.0 expected defect, so a WATCH and no CAPA.
// - Week 2026-12-07: L2_S32 shift B TORQUE_LOW 46 of 1,950 again: attached to the open CAPA.
// - Nothing else fires: the weekly counts repeat an 8-week pattern whose mean is the baseline, so
//   no point is beyond 2σ and no run of 8 sits above the centre line.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MONDAY0 = Date.UTC(2026, 6, 20); // Monday 20 Jul 2026
export const week = (i) => new Date(MONDAY0 + i * 7 * 86_400_000).toISOString().slice(0, 10);
export const WEEKS = 20; // weeks 0..19; week 19 is 2026-11-30, week 20 is 2026-12-07
export const SPIKE_WEEK = week(19);
export const SECOND_WEEK = week(20);

const PARTS = { A: 2100, B: 1950 };
const TORQUE = [10, 9, 11, 10, 9, 11, 10, 10]; // mean 10
const CLIP = [6, 5, 7, 6, 5, 7, 6, 6]; // mean 6
const UNCODED = 2;

/** One week of L2_S32 for one shift: { parts, torque, clip, total }. */
function s32(i, shift) {
  const spike = shift === 'B' && i >= 19;
  const torque = spike ? (i === 19 ? 48 : 46) : TORQUE[i % 8];
  const clip = CLIP[i % 8];
  return { parts: PARTS[shift], torque, clip, total: torque + clip + UNCODED };
}

/** L2_S40, shift A: 120 parts, 1 defect a week; 7 in the spike week. */
const s40 = (i) => ({ parts: 120, defects: i === 19 ? 7 : 1 });

function productionRows(weeks) {
  const rows = [];
  for (const i of weeks) {
    for (const shift of ['A', 'B']) {
      const r = s32(i, shift);
      rows.push(['L2_S32', week(i), shift, r.parts, r.total]);
    }
    const w = s40(i);
    rows.push(['L2_S40', week(i), 'A', w.parts, w.defects]);
  }
  return rows;
}

function defectRows(weeks) {
  const rows = [];
  for (const i of weeks) {
    for (const shift of ['A', 'B']) {
      const r = s32(i, shift);
      rows.push(['L2_S32', week(i), shift, 'TORQUE_LOW', r.torque]);
      rows.push(['L2_S32', week(i), shift, 'MISSING_CLIP', r.clip]);
    }
  }
  return rows;
}

const range = (a, b) => Array.from({ length: b - a }, (_, k) => a + k);
const toCsv = (header, rows) => [header.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
const PROD_HEADER = ['station_code', 'week_start', 'shift', 'parts', 'defects'];
const DEF_HEADER = ['station_code', 'week_start', 'shift', 'defect_code', 'defects'];

export const fixture = {
  production: () => toCsv(PROD_HEADER, productionRows(range(0, WEEKS))),
  defects: () => toCsv(DEF_HEADER, defectRows(range(0, WEEKS))),
  week2Production: () => toCsv(PROD_HEADER, productionRows([WEEKS])),
  week2Defects: () => toCsv(DEF_HEADER, defectRows([WEEKS])),
};

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(here, '..', 'samples');
  mkdirSync(out, { recursive: true });
  const files = {
    'm4_production.csv': fixture.production(),
    'm4_defects.csv': fixture.defects(),
    'm4_week2_production.csv': fixture.week2Production(),
    'm4_week2_defects.csv': fixture.week2Defects(),
  };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(out, name), text);
    console.log(`samples/${name}: ${text.trim().split('\n').length - 1} rows`);
  }
}
