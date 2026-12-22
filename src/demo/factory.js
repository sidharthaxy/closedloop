// The demo factory (M8, guide part 1). Pure: builds every file and page relative to a real date
// `today`, so the story runs the same on any day. The load job (src/jobs/demoFactory.js) sends the
// four CSV files through the real import code, runs real detection, records the plant's past
// decisions and runs real verification.
//
// The data is synthetic (lines and stations named L<line>_S<station>, a few defects per thousand parts).
//
// 3 lines, 25 stations, shifts A and B, 44 weeks up to the last full week plus 20 future weeks that
// stay hidden until the time slider reaches them. Weekly counts repeat a small pattern whose mean is
// the station's normal rate, so nothing signals by chance.
//
//   L2_S32 shift B  TORQUE_LOW 10 per 2,000 parts, then 52 and 58 in the last two full weeks: the
//                   spike that opens the story CAPA. SOP-L2-S32 v4: shift A 10 of 10 trained,
//                   shift B 4 of 7 (57%). Step 4 says "until it clicks"; the part specification
//                   table on the same page has the torque (25 ± 2 N·m, drawing DRW-L2-4471).
//                   After today: 7 per 2,000 (0.35%), so a fix that goes live now is FIXED at day 90.
//   L2_S18 shift A  MISSING_CLIP spike 6 weeks ago, closed as "operator error" with a refresher on
//                   SOP-L2-S18 v2 (re-issued unchanged); 90% of the shift trained today, so its clock
//                   starts today. After today: 10, then 12 per 2,000 vs 8 before: day 30 unclear,
//                   day 60 NOT FIXED, so it reopens.
//   9 past CAPAs    one spike each between 34 and 18 weeks ago, a systemic fix (method, equipment,
//                   material, measurement, environment, organisation, design) live 2 weeks later,
//                   then 30% fewer defects: verified FIXED at day 90 and closed during the load.
//
// Operator ids only (OP-<line><station><shift><n>), never names.

import { addDays } from '../engine/verification.js';
import { lastFullWeek } from './agentFixture.js';
import { mondayOnOrAfter } from './m7Fixture.js';

export const PAST_WEEKS = 44;
export const FUTURE_WEEKS = 20;
/** Detection's first scan runs as of this week, so later weeks are all evaluated (baselines need 8 weeks). */
export const FIRST_SCAN_WEEK = 8;
export const SHIFTS = ['A', 'B'];
export const STORY = { station: 'L2_S32', shift: 'B', code: 'TORQUE_LOW', sopCode: 'SOP-L2-S32', sopVersion: 4 };
export const OPERATOR_ERROR = { station: 'L2_S18', shift: 'A', code: 'MISSING_CLIP', sopCode: 'SOP-L2-S18' };

const WIGGLE = [0, -1, 1, 0, -1, 1, 0, 0]; // sums to 0: the 8-week mean is the station's normal rate
const POST = [0, -1, 1, 0];
const pattern = (mean, i) => Math.max(0, mean + WIGGLE[i % 8]);

// [code, parts per shift-week, [[defect code, mean per week], ...], uncoded per week, current SOP version]
// A station with a past fix was on the version before until the fix was published.
const STATIONS = [
  ['L1_S3', 2400, [['WELD_POROSITY', 12], ['SPATTER', 5]], 2, 3],
  ['L1_S5', 2400, [['WELD_POROSITY', 10], ['MISALIGNED', 4]], 1, 2],
  ['L1_S8', 2200, [['SEALANT_GAP', 9], ['SPATTER', 3]], 1, 2],
  ['L1_S10', 2200, [['MISALIGNED', 8]], 1, 3],
  ['L1_S12', 2000, [['SPATTER', 6], ['SCRATCH', 3]], 0, 2],
  ['L1_S14', 2000, [['SEALANT_GAP', 10]], 1, 2],
  ['L1_S17', 1800, [['MISSING_NUT', 7]], 1, 4],
  ['L1_S20', 1800, [['SCRATCH', 8]], 0, 2],
  ['L2_S12', 2100, [['SCRATCH', 9]], 1, 3],
  ['L2_S15', 2100, [['CONNECTOR_UNSEATED', 8], ['SCRATCH', 3]], 1, 3],
  ['L2_S18', 2000, [['MISSING_CLIP', 8], ['SCRATCH', 4]], 1, 2],
  ['L2_S21', 2000, [['LABEL_WRONG', 6]], 0, 2],
  ['L2_S24', 1900, [['TORQUE_HIGH', 8], ['SCRATCH', 3]], 1, 2],
  ['L2_S27', 1900, [['MISALIGNED', 9]], 1, 3],
  ['L2_S30', 2000, [['SCRATCH', 7]], 1, 2],
  ['L2_S32', 2000, [['TORQUE_LOW', 10], ['MISSING_CLIP', 4]], 1, 4],
  ['L2_S34', 2000, [['TORQUE_LOW', 6], ['LEAK', 3]], 1, 3],
  ['L3_S38', 2600, [['LEAK', 12]], 2, 3],
  ['L3_S40', 2600, [['CONNECTOR_UNSEATED', 6]], 1, 2],
  ['L3_S42', 2500, [['PAINT_RUN', 9], ['SCRATCH', 4]], 1, 2],
  ['L3_S44', 2500, [['LEAK', 8]], 1, 3],
  ['L3_S46', 2400, [['MISSING_CLIP', 7]], 1, 2],
  ['L3_S48', 2400, [['LABEL_WRONG', 6]], 0, 2],
  ['L3_S50', 2200, [['ELECTRICAL_TEST', 9], ['CONNECTOR_UNSEATED', 3]], 1, 4],
  ['L3_S36', 2600, [['SCRATCH', 8]], 1, 2],
].map(([code, parts, codes, uncoded, sopVersion]) => ({ code, parts, codes, uncoded, sopVersion }));

/**
 * The plant's past CAPAs that held: spike in week `spike` (index into the past weeks), fix live two
 * weeks later. Each is on its own station and defect code, as detection keys CAPAs.
 */
export const PAST_FIXES = [
  { station: 'L1_S3', shift: 'A', code: 'WELD_POROSITY', spike: 9, counts: [44, 47], category: 'EQUIPMENT', step: 2,
    cause: 'The shielding gas regulator wore and the flow drifted low; nothing checked the flow at start-up.',
    after: 'Check the gas flow meter at shift start and after each bottle change; replace the regulator if it reads outside the range on the weld card.' },
  { station: 'L1_S10', shift: 'B', code: 'MISALIGNED', spike: 11, counts: [34, 37], category: 'METHOD', step: 2,
    cause: 'Step 2 did not say to push the panel against both datum stops before clamping.',
    after: 'Push the panel against both datum stops, then close the clamp.' },
  { station: 'L1_S17', shift: 'A', code: 'MISSING_NUT', spike: 13, counts: [38, 41], category: 'ORGANISATIONAL', step: 1,
    cause: 'Nut feeder refills were left to the operator, who also covered the next station during breaks.',
    after: 'The team leader refills the nut feeder at each break; do not leave the station with the feeder below the refill line.' },
  { station: 'L2_S21', shift: 'B', code: 'LABEL_WRONG', spike: 15, counts: [27, 29], category: 'DESIGN', step: 3,
    cause: 'The label template kept the previous order\'s variant after a changeover; the default was removed from the template.',
    after: 'Scan the order barcode before printing and check the variant on the label matches the order sheet.' },
  { station: 'L3_S44', shift: 'A', code: 'LEAK', spike: 17, counts: [40, 42], category: 'MATERIAL', step: 2,
    cause: 'A new O-ring supplier\'s parts ran slightly undersized and goods-in had no gauge check.',
    after: 'Check each new O-ring lot with the go/no-go gauge at goods-in before it reaches the line.' },
  { station: 'L1_S20', shift: 'B', code: 'SCRATCH', spike: 19, counts: [35, 38], category: 'ENVIRONMENT', step: 1,
    cause: 'After the rack layout changed, parts were stacked without separators.',
    after: 'Put a foam separator between parts on the rack; never stack parts directly.' },
  { station: 'L1_S5', shift: 'A', code: 'WELD_POROSITY', spike: 10, counts: [32, 35], category: 'EQUIPMENT', step: 2,
    cause: 'Weld tips were dressed once per shift, not by weld count, so they wore out on long runs.',
    after: 'Dress the weld tips when the controller\'s weld counter reaches the limit on the tip card, and at shift start.' },
  { station: 'L1_S14', shift: 'B', code: 'SEALANT_GAP', spike: 12, counts: [46, 50], category: 'MATERIAL', step: 1,
    cause: 'A new sealant lot ran thinner and nothing at goods-in checked viscosity.',
    after: 'Check the sealant lot\'s viscosity label against the incoming inspection record before loading the drum.' },
  { station: 'L2_S15', shift: 'A', code: 'CONNECTOR_UNSEATED', spike: 14, counts: [30, 33], category: 'METHOD', step: 3,
    cause: 'Step 3 had no push-pull check after seating the connector.',
    after: 'Seat the connector until the latch clicks, then pull back on the housing to confirm it is locked.' },
  { station: 'L2_S24', shift: 'B', code: 'TORQUE_HIGH', spike: 16, counts: [52, 55], category: 'MEASUREMENT', step: 5,
    cause: 'The nutrunner was checked by calendar only and drifted between checks.',
    after: 'Run the torque check on the test joint and record it on the tool card before the first part of the shift.' },
  { station: 'L2_S27', shift: 'A', code: 'MISALIGNED', spike: 18, counts: [36, 38], category: 'METHOD', step: 3,
    cause: 'Step 3 did not say to seat the mirror base on the locating pins before clamping.',
    after: 'Seat the mirror base on both locating pins, then close the clamp.' },
  { station: 'L3_S38', shift: 'B', code: 'LEAK', spike: 20, counts: [60, 62], category: 'EQUIPMENT', step: 2,
    cause: 'The leak tester\'s test-head seal had no inspection or change rule.',
    after: 'Inspect the test-head seal at shift start and replace it if it is cut or flattened.' },
  { station: 'L3_S42', shift: 'A', code: 'PAINT_RUN', spike: 22, counts: [28, 30], category: 'ENVIRONMENT', step: 1,
    cause: 'Booth humidity rose with the season and the spray step had no humidity limit.',
    after: 'Check the booth humidity reading before spraying; stop and call the team leader if it is outside the range on the booth panel.' },
  { station: 'L3_S46', shift: 'B', code: 'MISSING_CLIP', spike: 24, counts: [36, 38], category: 'ORGANISATIONAL', step: 1,
    cause: 'Clip bin refills were not part of the shift handover, so shift B started with empty bins.',
    after: 'At handover, check both clip bins are full and sign the handover sheet.' },
  { station: 'L3_S50', shift: 'A', code: 'ELECTRICAL_TEST', spike: 26, counts: [58, 61], category: 'DESIGN', step: 4,
    cause: 'The harness routing let the connector pull loose before the end-of-line test; a routing clip was added to the drawing.',
    after: 'Route the harness through the clip on the bracket before connecting it.' },
];

/**
 * Open CAPAs part-way through, so every stage on the Overview has work in it: each spiked four and
 * five weeks ago. Investigating has a cause recorded; Fixing has an approved SOP change with the shift
 * still training; the manager case reopened twice.
 */
export const IN_FLIGHT = [
  { station: 'L1_S8', shift: 'A', code: 'SEALANT_GAP', counts: [36, 39], stage: 'INVESTIGATING', category: 'MATERIAL',
    cause: 'The sealant drums from the new warehouse sat in an unheated bay; cold sealant may be flowing short at the nozzle.' },
  { station: 'L3_S40', shift: 'B', code: 'CONNECTOR_UNSEATED', counts: [26, 28], stage: 'FIXING', category: 'METHOD', step: 2,
    cause: 'Step 2 did not say to check the connector latch after seating it.',
    after: 'Seat the connector until the latch clicks, then pull back on the housing to confirm it is locked.' },
  { station: 'L2_S12', shift: 'A', code: 'SCRATCH', counts: [33, 35], stage: 'MANAGER', category: 'ENVIRONMENT',
    cause: 'Two fixes to the part racks did not hold; the scratches come back within weeks. A manager has to decide on new racks.' },
];
const IN_FLIGHT_SPIKE = PAST_WEEKS - 6; // weeks 38 and 39 of 44: about a month before the last full week
const IN_FLIGHT_TRAINED = 3; // Fixing: 3 of 8 per shift trained on the new SOP version so far

const L2_S18_SPIKE = 38; // weeks 38 and 39: six weeks before the last full week
const L2_S18_COUNTS = [40, 42];
const STORY_COUNTS = [52, 58]; // the last two full weeks

const sopCodeOf = (station) => `SOP-${station.replace(/_/g, '-')}`;
const pad2 = (n) => String(n).padStart(2, '0');
/** OP-<line><station><shift 1|2><n>: L2_S32 shift B operator 3 -> OP-232203. */
export const operatorId = (station, shift, i) => {
  const [, line, st] = /^L(\d+)_S(\d+)$/.exec(station);
  return `OP-${line}${pad2(st)}${SHIFTS.indexOf(shift) + 1}${pad2(i)}`;
};

/** Active operators per station and shift (the story's shift B has 7). */
const crew = (station, shift) => {
  if (station === STORY.station) return shift === 'B' ? 7 : 10;
  if (station === OPERATOR_ERROR.station) return 10;
  return 8;
};

export function buildDemoFactory(today) {
  const lastPast = lastFullWeek(today);
  const pastWeeks = Array.from({ length: PAST_WEEKS }, (_, i) => addDays(lastPast, -7 * (PAST_WEEKS - 1 - i)));
  const firstFuture = mondayOnOrAfter(addDays(today, 1));
  const futureWeeks = Array.from({ length: FUTURE_WEEKS }, (_, k) => addDays(firstFuture, 7 * k));
  const monday = (i) => pastWeeks[i];
  const fixes = PAST_FIXES.map((f) => ({
    ...f,
    sopCode: sopCodeOf(f.station),
    fromVersion: STATIONS.find((s) => s.code === f.station).sopVersion - 1,
    publishedOn: addDays(monday(f.spike + 3), 2), // Wednesday of the second week after the spike
    trainedOn: monday(f.spike + 4), // the whole shift trained the next Monday: the clock starts then
  }));
  const opError = {
    ...OPERATOR_ERROR,
    sopCode: OPERATOR_ERROR.sopCode,
    fromVersion: 1,
    toVersion: 2,
    closedOn: addDays(today, -9),
    publishedOn: addDays(today, -9),
  };

  /** Defects of one code in one week. week: past index, or 'future' k. */
  const count = (st, shift, code, mean, past, k) => {
    const fix = fixes.find((f) => f.station === st.code && f.shift === shift && f.code === code);
    if (past !== null) {
      if (fix && past >= fix.spike && past < fix.spike + 2) return fix.counts[past - fix.spike];
      if (fix && past >= fix.spike + 4) return Math.round(mean * 0.7) + POST[past % 4];
      if (st.code === STORY.station && shift === STORY.shift && code === STORY.code && past >= PAST_WEEKS - 2) {
        return STORY_COUNTS[past - (PAST_WEEKS - 2)];
      }
      if (st.code === OPERATOR_ERROR.station && shift === OPERATOR_ERROR.shift && code === OPERATOR_ERROR.code
        && past >= L2_S18_SPIKE && past < L2_S18_SPIKE + 2) return L2_S18_COUNTS[past - L2_S18_SPIKE];
      const open = IN_FLIGHT.find((x) => x.station === st.code && x.shift === shift && x.code === code);
      if (open && past >= IN_FLIGHT_SPIKE && past < IN_FLIGHT_SPIKE + 2) return open.counts[past - IN_FLIGHT_SPIKE];
      return pattern(mean, past);
    }
    if (fix) return Math.round(mean * 0.7) + POST[k % 4];
    if (st.code === STORY.station && shift === STORY.shift && code === STORY.code) return [7, 6, 8, 7][k % 4];
    if (st.code === OPERATOR_ERROR.station && shift === OPERATOR_ERROR.shift && code === OPERATOR_ERROR.code) return k < 5 ? 10 : 12;
    return pattern(mean, PAST_WEEKS + k);
  };

  const production = [['station_code', 'week_start', 'shift', 'parts', 'defects']];
  const defects = [['station_code', 'week_start', 'shift', 'defect_code', 'defects']];
  const weeks = [...pastWeeks.map((w, i) => [w, i, null]), ...futureWeeks.map((w, k) => [w, null, k])];
  for (const st of STATIONS) {
    for (const [week, past, k] of weeks) {
      for (const shift of SHIFTS) {
        let total = st.uncoded;
        for (const [code, mean] of st.codes) {
          const n = count(st, shift, code, mean, past, k);
          total += n;
          defects.push([st.code, week, shift, code, n]);
        }
        production.push([st.code, week, shift, st.parts, total]);
      }
    }
  }

  // Roster: every shift of every station. Training: everyone on each station's SOP versions.
  const roster = [['operator_id', 'station_code', 'shift', 'active']];
  const training = [['operator_id', 'sop_code', 'sop_version', 'completed_on']];
  for (const st of STATIONS) {
    const sop = sopCodeOf(st.code);
    const fix = fixes.find((f) => f.station === st.code);
    for (const shift of SHIFTS) {
      const n = crew(st.code, shift);
      const list = Array.from({ length: n }, (_, i) => operatorId(st.code, shift, i + 1));
      list.forEach((op) => roster.push([op, st.code, shift, 'true']));
      // One operator who left: on the roster as inactive, so coverage counts active operators only.
      if (st.code === OPERATOR_ERROR.station && shift === OPERATOR_ERROR.shift) roster.push([operatorId(st.code, shift, n + 1), st.code, shift, 'false']);
      list.forEach((op, i) => {
        if (st.code === STORY.station) {
          training.push([op, sop, STORY.sopVersion - 1, addDays(today, -400)]);
          if (shift === 'A' || i < 4) training.push([op, sop, STORY.sopVersion, addDays(today, -60)]); // shift B: 4 of 7
        } else if (st.code === OPERATOR_ERROR.station) {
          training.push([op, sop, opError.fromVersion, addDays(today, -400)]);
          // The refresher on v2: 8 of 10 of shift A in the last week, the last two today (90% today).
          if (shift === OPERATOR_ERROR.shift) training.push([op, sop, opError.toVersion, i < 8 ? addDays(today, -8 + i) : today]);
          else training.push([op, sop, opError.toVersion, addDays(today, -5)]);
        } else if (IN_FLIGHT.some((x) => x.station === st.code && x.stage === 'FIXING')) {
          // The approved change is live; only the first few of each shift have trained on it.
          training.push([op, sop, st.sopVersion, addDays(today, -300)]);
          if (i < IN_FLIGHT_TRAINED) training.push([op, sop, st.sopVersion + 1, addDays(today, -3)]);
        } else if (fix) {
          training.push([op, sop, fix.fromVersion, addDays(today, -400)]);
          training.push([op, sop, fix.fromVersion + 1, fix.trainedOn]);
        } else {
          training.push([op, sop, st.sopVersion, addDays(today, -300)]);
        }
      });
    }
  }

  const csv = (rows) => `${rows.map((r) => r.join(',')).join('\n')}\n`;
  return {
    today,
    pastWeeks,
    futureWeeks,
    firstScanAsOf: addDays(pastWeeks[FIRST_SCAN_WEEK], 6),
    stations: STATIONS.map((s) => s.code),
    lines: [...new Set(STATIONS.map((s) => s.code.split('_')[0]))],
    files: [
      { kind: 'line', fileName: 'demo_factory_production.csv', text: csv(production) },
      { kind: 'defects', fileName: 'demo_factory_defects.csv', text: csv(defects) },
      { kind: 'roster', fileName: 'demo_factory_roster.csv', text: csv(roster) },
      { kind: 'training', fileName: 'demo_factory_training.csv', text: csv(training) },
    ],
    // The plant's past decisions, recorded on the CAPAs detection opens for these spikes.
    history: [
      ...fixes.map((f) => ({
        station: f.station, shift: f.shift, code: f.code, category: f.category, systemicCause: f.cause,
        sopChange: { sopCode: f.sopCode, baseVersion: f.fromVersion, newVersion: f.fromVersion + 1, stepNo: f.step, afterText: f.after,
          reason: f.cause, publishedOn: f.publishedOn },
        decidedOn: monday(f.spike + 2),
        expected: 'FIXED',
      })),
      {
        station: opError.station, shift: opError.shift, code: opError.code, category: 'OPERATOR_ERROR', systemicCause: null,
        sopChange: { sopCode: opError.sopCode, baseVersion: opError.fromVersion, newVersion: opError.toVersion, stepNo: 2,
          afterText: SOP_PAGES.L2_S18.steps[1][1], reason: 'Closed as operator error: SOP re-issued unchanged for a refresher.', publishedOn: opError.publishedOn },
        decidedOn: opError.closedOn,
        closedManually: true,
        expected: 'CLOSED_MANUAL',
      },
    ],
    // Open CAPAs part-way through (Investigating, Fixing, Needs a manager).
    inFlight: IN_FLIGHT.map((x) => {
      const st = STATIONS.find((s) => s.code === x.station);
      return {
        station: x.station, shift: x.shift, code: x.code, stage: x.stage, category: x.category, systemicCause: x.cause,
        decidedOn: addDays(today, -14),
        sopChange: x.stage === 'FIXING'
          ? { sopCode: sopCodeOf(x.station), baseVersion: st.sopVersion, newVersion: st.sopVersion + 1, stepNo: x.step, afterText: x.after,
            reason: x.cause, publishedOn: addDays(today, -4) }
          : null,
        reopenedOn: x.stage === 'MANAGER' ? addDays(today, -10) : null,
      };
    }),
    story: { ...STORY, spikeWeeks: pastWeeks.slice(-2) },
    operatorError: { ...OPERATOR_ERROR, effectiveDate: today, spikeWeeks: pastWeeks.slice(L2_S18_SPIKE, L2_S18_SPIKE + 2) },
  };
}

// ---------- SOP pages in the QMS space (Confluence storage) ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const p = (s) => `<p>${esc(s)}</p>`;
const row = (cells, head = false) => `<tr>${cells.map((c) => (head ? `<th>${p(c)}</th>` : `<td>${p(c)}</td>`)).join('')}</tr>`;

export const SOP_PAGES = {
  L2_S32: {
    title: 'SOP-L2-S32 Door hinge bolting',
    operation: 'Door hinge bolting', owner: 'Line 2 process engineer', version: STORY.sopVersion,
    steps: [
      ['1', 'Pick the door hinge from the left bin and seat it on the fixture.', 'Locating pins fully engaged; no gap.', 'A hinge off the pins is bolted out of position.'],
      ['2', 'Hand-start both hinge bolts.', 'Bolts turn freely for two turns.', 'Cross-threading weakens the joint.'],
      ['3', 'Fit the nutrunner socket square to the first bolt.', 'Socket fully on the bolt head.', 'An angled socket stops short of torque.'],
      ['4', 'Run the nutrunner on both bolts until it clicks.', 'Click heard on each bolt.', 'Under-torqued hinge bolts loosen in the field.'],
      ['5', 'Mark both bolts with the paint pen.', 'Paint line across bolt and hinge.', 'Shows the bolt was tightened.'],
      ['6', 'Release the door to the next station.', 'Green light on the station panel.', 'Keeps the line moving.'],
    ],
    specs: [
      ['Hinge bolt tightening torque (both bolts)', '25 ± 2 N·m', 'Drawing DRW-L2-4471 rev C, note 6'],
      ['Hinge bolt', 'M8 x 1.25, property class 8.8', 'Drawing DRW-L2-4471 rev C, item 3'],
      ['Hinge position', 'Both locating pins engaged, no gap to the door skin', 'Drawing DRW-L2-4471 rev C, view B'],
    ],
  },
  L2_S18: {
    title: 'SOP-L2-S18 Door trim clip fitting',
    operation: 'Door trim clip fitting', owner: 'Line 2 process engineer', version: 2,
    steps: [
      ['1', 'Take the trim panel from the rack and check the clip towers are not cracked.', 'No white stress marks.', 'A cracked tower does not hold a clip.'],
      ['2', 'Fit both clips and press until they click.', 'Two clicks.', 'A missing clip rattles and lets water in.'],
      ['3', 'Offer the panel to the door and push along the clip line.', 'Panel flush along the edge.', 'Uneven pressure leaves a clip unseated.'],
      ['4', 'Release the door to the next station.', 'Green light on the station panel.', 'Keeps the line moving.'],
    ],
    specs: [],
  },
  L2_S27: {
    title: 'SOP-L2-S27 Door mirror fitting',
    operation: 'Door mirror fitting', owner: 'Line 2 process engineer', version: 3,
    steps: [
      ['1', 'Take the mirror from the sequenced rack, matching the door\'s side.', 'Rack label matches the door.', 'A wrong-side mirror cannot be fitted.'],
      ['2', 'Feed the mirror connector through the door grommet.', 'Grommet fully seated.', 'An unseated grommet lets water in.'],
      ['3', PAST_FIXES.find((f) => f.station === 'L2_S27').after, 'Both pins visible through the base slots.', 'A base off the pins is fitted out of line.'],
      ['4', 'Run the nutrunner on the three mirror nuts.', 'Green light on the controller.', 'Loose nuts let the mirror vibrate.'],
      ['5', 'Plug in the mirror connector and fit the trim cover.', 'Connector latch clicked.', 'A loose connector fails the end-of-line test.'],
    ],
    specs: [],
  },
};

export const DEMO_PAGE_NOTE = 'Demo factory page, created by ClosedLoop. "Remove demo data" on the Demo tab deletes it.';

export function sopPageStorage(stationCode) {
  const sop = SOP_PAGES[stationCode];
  const details = [
    ['SOP code', sopCodeOf(stationCode)], ['Line and station', stationCode], ['Operation', sop.operation],
    ['Owner', sop.owner], ['Version', String(sop.version)],
  ];
  return [
    p(DEMO_PAGE_NOTE),
    `<table><tbody>${details.map((d) => row(d)).join('')}</tbody></table>`,
    '<h2>Steps</h2>',
    `<table><tbody>${row(['Step', 'Instruction', 'Key point', 'Reason'], true)}${sop.steps.map((s) => row(s)).join('')}</tbody></table>`,
    ...(sop.specs.length
      ? ['<h2>Part specification</h2>', `<table><tbody>${row(['Characteristic', 'Specification', 'Source'], true)}${sop.specs.map((s) => row(s)).join('')}</tbody></table>`]
      : []),
  ].join('');
}
