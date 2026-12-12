// The M7 verification test fixture (dev only, loaded from the Demo tab). Pure: builds every row
// relative to a real date `today`, so the slider shows the same story on any day.
//
// Line L9, shift A, two stations. Each has 8 baseline weeks, a 2-week spike, 2 weeks of fix work,
// then 20 future weeks that stay hidden until the slider reaches them. The SOP change and 9 of 10
// active operators trained put E on `today` for both CAPAs.
//
//   L9_S1  TORQUE_LOW    p0 0.50%  post ~0.35%            day 30 HOLDING, 60 HOLDING, 90 FIXED -> closes
//   L9_S2  MISSING_CLIP  p0 0.40%  post 0.50% then 0.60%  day 30 INCONCLUSIVE, 60 NOT_FIXED -> reopens
//
// L9_S2 was closed earlier as "operator error" after a refresher (SOP re-issued), so it starts in
// CLOSED_MANUAL and comes back. Operator ids only, never names.

import { addDays } from '../engine/verification.js';

export const FIXTURE_LINE = 'L9';
const PARTS = 2000;
const SHIFT = 'A';

/** The Monday on or after `day`. */
export function mondayOnOrAfter(day) {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 Sunday
  return addDays(day, (8 - dow) % 7);
}

const STATIONS = [
  {
    code: 'L9_S1',
    defectCode: 'TORQUE_LOW',
    baseline: 10,
    spike: [50, 52],
    fixWeeks: [24, 7],
    post: (k) => [7, 6, 8, 7][k % 4],
    other: { code: 'MISSING_CLIP', perWeek: 4 },
    stage: 'INVESTIGATE',
    rootCauseCategory: 'METHOD',
    sop: { sopCode: 'SOP-L9-S1', newVersion: 5, publishedDaysBefore: 2, stepNo: 4,
      afterText: 'Step 4: run the nutrunner to the click, then check the torque reading before releasing the part.',
      reason: 'Torque check was not part of step 4.' },
    opBase: 9100,
    expected: { 30: 'HOLDING', 60: 'HOLDING', 90: 'FIXED' },
  },
  {
    code: 'L9_S2',
    defectCode: 'MISSING_CLIP',
    baseline: 8,
    spike: [40, 42],
    fixWeeks: [20, 10],
    post: (k) => (k < 5 ? 10 : 12),
    other: { code: 'TORQUE_LOW', perWeek: 3 },
    stage: 'CLOSED_MANUAL',
    rootCauseCategory: 'OPERATOR_ERROR',
    sop: { sopCode: 'SOP-L9-S2', newVersion: 3, publishedDaysBefore: 0, stepNo: 2,
      afterText: 'Step 2 (re-issued unchanged for a refresher): fit both clips and press until they click.',
      reason: 'Closed as operator error: refresher training only.' },
    opBase: 9200,
    expected: { 30: 'INCONCLUSIVE', 60: 'NOT_FIXED' },
  },
];

export function buildM7Fixture(today) {
  // Post weeks start on the Monday after today; the last week of fix work may start on today itself.
  const first = mondayOnOrAfter(addDays(today, 1));
  const preWeeks = Array.from({ length: 12 }, (_, i) => addDays(first, -7 * (12 - i)));
  const postWeeks = Array.from({ length: 20 }, (_, k) => addDays(first, 7 * k));
  const out = {
    today, effective: today, firstPostWeek: first, lastPreWeek: preWeeks[11],
    line: FIXTURE_LINE, stations: [], production: [], defects: [], roster: [], training: [], capas: [],
  };
  for (const st of STATIONS) {
    out.stations.push({ code: st.code });
    const add = (week, main) => {
      const other = st.other.perWeek;
      out.production.push({ stationCode: st.code, week, shift: SHIFT, parts: PARTS, defects: main + other });
      out.defects.push({ stationCode: st.code, week, shift: SHIFT, defectCode: st.defectCode, defects: main });
      out.defects.push({ stationCode: st.code, week, shift: SHIFT, defectCode: st.other.code, defects: other });
    };
    preWeeks.slice(0, 8).forEach((w) => add(w, st.baseline));
    preWeeks.slice(8, 10).forEach((w, i) => add(w, st.spike[i]));
    preWeeks.slice(10, 12).forEach((w, i) => add(w, st.fixWeeks[i]));
    postWeeks.forEach((w, k) => add(w, st.post(k)));

    for (let i = 1; i <= 11; i += 1) {
      const operator = `OP-${st.opBase + i}`;
      out.roster.push({ operator, stationCode: st.code, shift: SHIFT, active: i <= 10 });
      if (i <= 9) out.training.push({ operator, sop: st.sop.sopCode, version: st.sop.newVersion, completedOn: today });
      // Everyone had the previous version: it does not count for the new one.
      out.training.push({ operator, sop: st.sop.sopCode, version: st.sop.newVersion - 1, completedOn: addDays(today, -400) });
    }

    const x0 = st.baseline * 8;
    const spikeX = st.spike[0] + st.spike[1];
    out.capas.push({
      stationCode: st.code,
      shift: SHIFT,
      defectCode: st.defectCode,
      stage: st.stage,
      rootCauseCategory: st.rootCauseCategory,
      baselineStart: preWeeks[0],
      baselineEnd: preWeeks[7],
      n0: PARTS * 8,
      x0,
      spikeStart: preWeeks[8],
      spikeEnd: preWeeks[9],
      spikeN: PARTS * 2,
      spikeX,
      ps: spikeX / (PARTS * 2),
      closedOn: st.stage === 'CLOSED_MANUAL' ? today : null,
      sopChange: {
        sopCode: st.sop.sopCode,
        newVersion: st.sop.newVersion,
        baseVersion: st.sop.newVersion - 1,
        stepNo: st.sop.stepNo,
        afterText: st.sop.afterText,
        reason: st.sop.reason,
        publishedOn: addDays(today, -st.sop.publishedDaysBefore),
      },
      expected: st.expected,
    });
  }
  return out;
}
