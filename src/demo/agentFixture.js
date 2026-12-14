// The M5 agent test fixture (dev only, Demo tab). Pure: builds the four CSV files the Data tab
// imports, relative to a real date `today`, plus the test SOP page. The job sends them through the
// real import code (src/jobs/loadAgentFixture.js), then real detection opens the CAPA.
//
// Line 2, 12 weeks ending with the last full week, shifts A and B, operator ids only:
//   L2_S35  2,000 parts per shift-week. TORQUE_LOW 10 per week on average (0.5 per 100), MISSING_CLIP 4,
//           1 uncoded. Shift B's last two weeks: TORQUE_LOW 52 and 58 (2.6 and 2.9 per 100): a CAPA.
//           SOP-L2-S35 v4: shift A 10 of 10 trained, shift B 4 of 7 (57%); everyone had v3.
//   L2_S36  1,800 parts, SCRATCH about 8 per week, flat.      SOP-L2-S36 v2, everyone trained.
//   L2_S37  2,200 parts, LEAK about 12 per week, flat.         SOP-L2-S37 v5, everyone trained.
// The weekly counts repeat an 8-week pattern whose mean is the baseline (as in the M4 fixture), so
// nothing else signals. No ML scores: rank-stations falls back to plain failure rate.

const DAY_MS = 86_400_000;
const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY_MS).toISOString().slice(0, 10);

export const AGENT_FIXTURE_LINE = 'L2';
export const AGENT_FIXTURE_STATIONS = ['L2_S35', 'L2_S36', 'L2_S37'];
export const SPIKE = { station: 'L2_S35', shift: 'B', code: 'TORQUE_LOW', counts: [52, 58] };
const WEEKS = 12;
const SHIFTS = ['A', 'B'];

const pattern = (mean) => [0, -1, 1, 0, -1, 1, 0, 0].map((d) => mean + d);
const STATIONS = [
  { code: 'L2_S35', parts: 2000, codes: [['TORQUE_LOW', pattern(10)], ['MISSING_CLIP', pattern(4)]], uncoded: 1 },
  { code: 'L2_S36', parts: 1800, codes: [['SCRATCH', pattern(8)]], uncoded: 0 },
  { code: 'L2_S37', parts: 2200, codes: [['LEAK', pattern(12)]], uncoded: 0 },
];

/** Monday of the last full week before `today` (a week ending on or before today). */
export function lastFullWeek(today) {
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday 0
  const thisMonday = addDays(today, -dow);
  return dow === 6 ? thisMonday : addDays(thisMonday, -7);
}

const ops = (from, n) => Array.from({ length: n }, (_, i) => `OP-${from + i}`);
const ROSTER = {
  L2_S35: { A: ops(3501, 10), B: ops(3521, 7) },
  L2_S36: { A: ops(3601, 8), B: ops(3621, 8) },
  L2_S37: { A: ops(3701, 8), B: ops(3721, 8) },
};
const SOP = { L2_S35: ['SOP-L2-S35', 4], L2_S36: ['SOP-L2-S36', 2], L2_S37: ['SOP-L2-S37', 5] };
const TRAINED_B_S35 = 4; // of 7: 57%

export function buildAgentFixture(today) {
  const last = lastFullWeek(today);
  const weeks = Array.from({ length: WEEKS }, (_, i) => addDays(last, -7 * (WEEKS - 1 - i)));
  const production = [['station_code', 'week_start', 'shift', 'parts', 'defects']];
  const defects = [['station_code', 'week_start', 'shift', 'defect_code', 'defects']];
  weeks.forEach((week, i) => {
    for (const st of STATIONS) {
      for (const shift of SHIFTS) {
        let total = st.uncoded;
        for (const [code, pat] of st.codes) {
          let n = pat[i % 8];
          const k = i - (WEEKS - SPIKE.counts.length);
          if (st.code === SPIKE.station && shift === SPIKE.shift && code === SPIKE.code && k >= 0) n = SPIKE.counts[k];
          total += n;
          defects.push([st.code, week, shift, code, n]);
        }
        production.push([st.code, week, shift, st.parts, total]);
      }
    }
  });
  const roster = [['operator_id', 'station_code', 'shift', 'active']];
  const training = [['operator_id', 'sop_code', 'sop_version', 'completed_on']];
  for (const [station, shifts] of Object.entries(ROSTER)) {
    const [sop, v] = SOP[station];
    for (const [shift, list] of Object.entries(shifts)) {
      list.forEach((op, i) => {
        roster.push([op, station, shift, 'true']);
        training.push([op, sop, v - 1, addDays(today, -400)]);
        const trained = station !== 'L2_S35' || shift === 'A' || i < TRAINED_B_S35;
        if (trained) training.push([op, sop, v, addDays(today, -60)]);
      });
    }
  }
  const csv = (rows) => `${rows.map((r) => r.join(',')).join('\n')}\n`;
  return {
    today,
    weeks,
    spikeWeeks: weeks.slice(-SPIKE.counts.length),
    files: [
      { kind: 'line', fileName: 'agent_fixture_production.csv', text: csv(production) },
      { kind: 'defects', fileName: 'agent_fixture_defects.csv', text: csv(defects) },
      { kind: 'roster', fileName: 'agent_fixture_roster.csv', text: csv(roster) },
      { kind: 'training', fileName: 'agent_fixture_training.csv', text: csv(training) },
    ],
    expected: {
      capa: { station: SPIKE.station, shift: SPIKE.shift, defectCode: SPIKE.code },
      coverage: { A: { active: 10, trained: 10 }, B: { active: 7, trained: TRAINED_B_S35 } },
    },
  };
}

// ---------- the test SOP page (Confluence storage) ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const p = (s) => `<p>${esc(s)}</p>`;
const row = (cells, head = false) => `<tr>${cells.map((c) => (head ? `<th>${p(c)}</th>` : `<td>${p(c)}</td>`)).join('')}</tr>`;

export const FIXTURE_SOP_TITLE = 'SOP-L2-S35 Door hinge bolting (agent test fixture)';

export function fixtureSopStorage() {
  const details = [
    ['SOP code', 'SOP-L2-S35'], ['Line and station', 'L2_S35'], ['Operation', 'Door hinge bolting'],
    ['Owner', 'Line 2 process engineer'], ['Version', '4'],
  ];
  const steps = [
    ['1', 'Pick the door hinge from the left bin and seat it on the fixture.', 'Locating pins fully engaged; no gap.', 'A hinge off the pins is bolted out of position.'],
    ['2', 'Hand-start both hinge bolts.', 'Bolts turn freely for two turns.', 'Cross-threading weakens the joint.'],
    ['3', 'Fit the nutrunner socket square to the first bolt.', 'Socket fully on the bolt head.', 'An angled socket stops short of torque.'],
    ['4', 'Run the nutrunner on both bolts until it clicks.', 'Click heard on each bolt.', 'Under-torqued hinge bolts loosen in the field.'],
    ['5', 'Mark both bolts with the paint pen.', 'Paint line across bolt and hinge.', 'Shows the bolt was tightened.'],
    ['6', 'Release the door to the next station.', 'Green light on the station panel.', 'Keeps the line moving.'],
  ];
  return [
    p('ClosedLoop agent test fixture (development only). Undo the fixture import on the Data tab to remove it.'),
    `<table><tbody>${details.map((d) => row(d)).join('')}</tbody></table>`,
    '<h2>Steps</h2>',
    `<table><tbody>${row(['Step', 'Instruction', 'Key point', 'Reason'], true)}${steps.map((s) => row(s)).join('')}</tbody></table>`,
  ].join('');
}
