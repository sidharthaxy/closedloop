// Evidence ids (M5). Every number an agent action returns carries an id that says where it came
// from; draft-sop-change accepts only ids that resolve to stored data. Pure: the action checks each
// parsed id against the database (src/actions/draftSopChange.js).
//
//   signal:<signalId>                         a detection signal (signals table)
//   verdict:<verdictId>                       a checkpoint verdict (verdicts table)
//   capa:<KEY>:baseline | capa:<KEY>:spike    the CAPA's normal and spike numbers (capas table)
//   shifts:<KEY>                              the CAPA's defect rate by shift in its spike weeks
//   training:<KEY>:<shift>                    training coverage of one shift at the CAPA's station
//   proposal:<id>                             a root cause the agent proposed
//   station-rate:<STATION>:<from>:<to>        a station's failure rate over a window (rank-stations)
//   ml:<STATION>                              a station's ML score (ml_station_scores)
//   sop-step:<pageId>:<stepNo>                a step of an SOP page in Confluence
//   sop-spec:<pageId>:<row>                   a row of the SOP page's part specification table

export const EVIDENCE_KINDS = Object.freeze(['signal', 'verdict', 'capa', 'shifts', 'training', 'proposal', 'station-rate', 'ml', 'sop-step', 'sop-spec']);

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9-]{6,64}$/;
const STATION = /^[A-Z0-9_]{2,64}$/;

export const evidenceId = {
  signal: (id) => `signal:${id}`,
  verdict: (id) => `verdict:${id}`,
  capa: (key, part) => `capa:${key}:${part}`,
  shifts: (key) => `shifts:${key}`,
  training: (key, shift) => `training:${key}:${shift}`,
  proposal: (id) => `proposal:${id}`,
  stationRate: (code, from, to) => `station-rate:${code}:${from}:${to}`,
  ml: (code) => `ml:${code}`,
  sopStep: (pageId, stepNo) => `sop-step:${pageId}:${stepNo}`,
  sopSpec: (pageId, row) => `sop-spec:${pageId}:${row}`,
};

/** One id -> { kind, ...fields } or { invalid: reason }. */
export function parseEvidenceId(raw) {
  const id = String(raw ?? '').trim();
  const [kind, ...rest] = id.split(':');
  const bad = (why) => ({ raw: id, invalid: why });
  switch (kind) {
    case 'signal':
    case 'verdict':
    case 'proposal':
      return rest.length === 1 && ID.test(rest[0]) ? { raw: id, kind, id: rest[0] } : bad('expected <kind>:<id>');
    case 'capa':
      return rest.length === 2 && KEY.test(rest[0]) && ['baseline', 'spike'].includes(rest[1])
        ? { raw: id, kind, key: rest[0], part: rest[1] } : bad('expected capa:<KEY>:baseline or capa:<KEY>:spike');
    case 'shifts':
      return rest.length === 1 && KEY.test(rest[0]) ? { raw: id, kind, key: rest[0] } : bad('expected shifts:<KEY>');
    case 'training':
      return rest.length === 2 && KEY.test(rest[0]) && /^[A-Za-z0-9]{1,16}$/.test(rest[1])
        ? { raw: id, kind, key: rest[0], shift: rest[1] } : bad('expected training:<KEY>:<shift>');
    case 'station-rate':
      return rest.length === 3 && STATION.test(rest[0]) && DATE.test(rest[1]) && DATE.test(rest[2])
        ? { raw: id, kind, station: rest[0], from: rest[1], to: rest[2] } : bad('expected station-rate:<STATION>:<from>:<to>');
    case 'ml':
      return rest.length === 1 && STATION.test(rest[0]) ? { raw: id, kind, station: rest[0] } : bad('expected ml:<STATION>');
    case 'sop-step':
      return rest.length === 2 && /^\d{1,20}$/.test(rest[0]) && /^\d{1,3}$/.test(rest[1])
        ? { raw: id, kind, pageId: rest[0], stepNo: Number(rest[1]) } : bad('expected sop-step:<pageId>:<stepNo>');
    case 'sop-spec':
      return rest.length === 2 && /^\d{1,20}$/.test(rest[0]) && /^\d{1,3}$/.test(rest[1])
        ? { raw: id, kind, pageId: rest[0], row: Number(rest[1]) } : bad('expected sop-spec:<pageId>:<row>');
    default:
      return bad(`unknown kind "${kind}"`);
  }
}

/** "a, b" or ["a","b"] -> unique parsed ids (at most 30). */
export function parseEvidenceList(input) {
  const list = Array.isArray(input) ? input : String(input ?? '').split(/[\s,;]+/);
  const seen = new Set();
  const out = [];
  for (const x of list.map((s) => String(s).trim()).filter(Boolean)) {
    if (seen.has(x)) continue;
    seen.add(x);
    out.push(parseEvidenceId(x));
  }
  return out.slice(0, 30);
}
