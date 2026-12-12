// Writes sample CSV files for testing the Data tab import (M2), into samples/ (git-ignored).
//
//   node scripts/make-sample-csv.mjs
//
// line_data_5000.csv  25 stations (lines L5, L6) x shifts A, B x 100 weeks = 5,000 rows
// defects.csv         defect codes for station L5_S1 (a breakdown of its line data defects)
// roster.csv          4 operators per station and shift (IDs only, no names)
// training.csv        SOP training for the L5_S1 operators
// line_data_bad.csv   one of every row error the import must reject, and nothing is imported
//
// Stations are on lines 5 and 6 so they never collide with the demo factory's Line 2.
// The numbers are seeded, so every run writes the same files.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MONDAY0 = Date.UTC(2025, 0, 6); // Monday 6 Jan 2025
const week = (i) => new Date(MONDAY0 + i * 7 * 86_400_000).toISOString().slice(0, 10);

export const STATIONS = [
  ...Array.from({ length: 13 }, (_, i) => `L5_S${i + 1}`),
  ...Array.from({ length: 12 }, (_, i) => `L6_S${i + 1}`),
];
export const SHIFTS = ['A', 'B'];
export const WEEKS = 100;

/** Rows of line data: [station, week, shift, parts, defects]. */
export function lineDataRows() {
  const rand = rng(20261212);
  const rows = [];
  for (const station of STATIONS) {
    const p = 0.004 + rand() * 0.02;
    for (let w = 0; w < WEEKS; w += 1) {
      for (const shift of SHIFTS) {
        // Week 51 is a plant shutdown: zero output (the engine skips these weeks).
        const parts = w === 51 ? 0 : 900 + Math.floor(rand() * 400);
        let defects = 0;
        for (let k = 0; k < parts; k += 1) if (rand() < p) defects += 1;
        rows.push([station, week(w), shift, parts, defects]);
      }
    }
  }
  return rows;
}

const toCsv = (header, rows) => [header.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';

export function lineDataCsv() {
  return toCsv(['station_code', 'week_start', 'shift', 'parts', 'defects'], lineDataRows());
}

export function defectsCsv() {
  const codes = ['TORQUE_LOW', 'MISSING_CLIP', 'SCRATCH'];
  const rows = [];
  for (const [station, wk, shift, , defects] of lineDataRows()) {
    if (station !== 'L5_S1' || defects === 0) continue;
    // Split the total over up to three codes, leaving some defects uncoded (they count as QC_FAIL).
    const a = Math.floor(defects * 0.6);
    const b = Math.floor(defects * 0.25);
    if (a) rows.push([station, wk, shift, codes[0], a]);
    if (b) rows.push([station, wk, shift, codes[1], b]);
  }
  return toCsv(['station_code', 'week_start', 'shift', 'defect_code', 'defects'], rows);
}

export function rosterCsv() {
  const rows = [];
  let n = 1000;
  for (const station of STATIONS) {
    for (const shift of SHIFTS) {
      for (let k = 0; k < 4; k += 1) {
        n += 1;
        rows.push([`OP-${n}`, station, shift, k === 3 && shift === 'A' ? 'false' : 'true']);
      }
    }
  }
  return toCsv(['operator_id', 'station_code', 'shift', 'active'], rows);
}

export function trainingCsv() {
  // The first 8 operators are L5_S1's (shift A then B); train 3 of 4 on A and 2 of 4 on B.
  const rows = [
    ['OP-1001', 'SOP-L5-S1', 3, '2026-01-12'],
    ['OP-1002', 'SOP-L5-S1', 3, '2026-01-13'],
    ['OP-1003', 'SOP-L5-S1', 3, '2026-01-14'],
    ['OP-1005', 'SOP-L5-S1', 3, '2026-01-12'],
    ['OP-1006', 'SOP-L5-S1', 3, '2026-01-20'],
  ];
  return toCsv(['operator_id', 'sop_code', 'sop_version', 'completed_on'], rows);
}

export function badLineDataCsv() {
  return [
    'station_code,week_start,shift,parts,defects',
    'L5_S1,2025-01-06,A,1000,5', //           2  ok on its own
    'Station 7,2025-01-06,A,1000,5', //       3  not a station code
    'L5_S1,2025-01-08,A,1000,5', //           4  not a Monday
    'L5_S1,2025-02-30,A,1000,5', //           5  no such date
    'L5_S1,2025-01-13,A,-40,0', //            6  negative
    'L5_S1,2025-01-13,B,1000,1200', //        7  defects > parts
    'L5_S1,2025-01-20,A,1000,2.5', //         8  not a whole number
    'L5_S1,2025-01-06,A,990,4', //            9  duplicate of line 2
    'L5_S1,2025-01-27,,1000,5', //            10 empty shift
  ].join('\n') + '\n';
}

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(here, '..', 'samples');
  mkdirSync(out, { recursive: true });
  const files = {
    'line_data_5000.csv': lineDataCsv(),
    'defects.csv': defectsCsv(),
    'roster.csv': rosterCsv(),
    'training.csv': trainingCsv(),
    'line_data_bad.csv': badLineDataCsv(),
  };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(out, name), text);
    console.log(`${name.padEnd(20)} ${String(text.trim().split('\n').length - 1).padStart(5)} rows  ${text.length} bytes`);
  }
}
