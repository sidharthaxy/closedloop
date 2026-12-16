// The four CSV formats ClosedLoop imports, and every check made on them. Pure functions, no Forge
// imports: the import job (src/jobs/importCsv.js) loads what the checks need from Forge SQL and
// passes it in.
//
// Formats (Sidhartha's decisions, 12 Dec 2026):
//   line     station_code, week_start, shift, parts, defects        -> production_weekly (source 'csv')
//   defects  station_code, week_start, shift, defect_code, defects  -> defects_weekly    (source 'csv')
//   roster   operator_id, station_code, shift, active               -> roster
//   training operator_id, sop_code, sop_version, completed_on       -> sop_training
//
// Rules:
// - A file imports whole or not at all: any error rejects every row, with a list of errors by line.
// - Line data creates the lines and stations it names (L2_S32 -> line L2, station L2_S32).
// - Defect codes break down a station-week-shift's total defects. They may not add up to more than
//   that total (and so never more than its parts). Defects not broken down by code count as one code,
//   QC_FAIL (also the only code in Outside-derived data).
// - Operator IDs only: no names are stored. An ID has no spaces, so "Ravi Kumar" is rejected.

import { isBlank, parseLine, splitLines, stripBom } from './csv.js';

export const UNCODED_DEFECT_CODE = 'QC_FAIL';
export const MAX_COUNT = 10_000_000; // parts or defects in one station-week-shift
export const MAX_ROWS = 100_000; // data rows in one file

export const FORMATS = {
  line: {
    label: 'Line data',
    fileName: 'line_data.csv',
    columns: ['station_code', 'week_start', 'shift', 'parts', 'defects'],
    help:
      'Parts made and total defects per station, week and shift. week_start is the Monday of the week ' +
      '(YYYY-MM-DD). New station codes such as L2_S32 create the line and station. Re-importing updates ' +
      'the same rows; it never adds duplicates.',
    example: [
      ['L2_S32', '2026-03-02', 'A', '1180', '9'],
      ['L2_S32', '2026-03-02', 'B', '1104', '31'],
      ['L2_S33', '2026-03-02', 'A', '0', '0'],
    ],
  },
  defects: {
    label: 'Defects by code',
    fileName: 'defects.csv',
    columns: ['station_code', 'week_start', 'shift', 'defect_code', 'defects'],
    help:
      'Optional breakdown of the line data defects by defect code. Import line data first. The codes for a ' +
      'station, week and shift may not add up to more than its total defects; any defects left over count ' +
      `as ${UNCODED_DEFECT_CODE}. Re-importing a station, week and shift replaces its breakdown.`,
    example: [
      ['L2_S32', '2026-03-02', 'B', 'TORQUE_LOW', '24'],
      ['L2_S32', '2026-03-02', 'B', 'MISSING_CLIP', '7'],
    ],
  },
  roster: {
    label: 'Roster',
    fileName: 'roster.csv',
    columns: ['operator_id', 'station_code', 'shift', 'active'],
    help:
      'Which operator works which station and shift. operator_id is an ID such as OP-1042, never a name. ' +
      'active is true or false (empty means true). The station must already exist (import line data first).',
    example: [
      ['OP-1042', 'L2_S32', 'B', 'true'],
      ['OP-1043', 'L2_S32', 'B', 'true'],
      ['OP-0977', 'L2_S32', 'A', 'false'],
    ],
  },
  training: {
    label: 'Training',
    fileName: 'training.csv',
    columns: ['operator_id', 'sop_code', 'sop_version', 'completed_on'],
    help:
      'Who has been trained on which SOP version, and when (YYYY-MM-DD). Every operator must be on the ' +
      'roster (import the roster first). An operator with no row for an SOP version counts as not known ' +
      'to be trained, not as untrained.',
    example: [
      ['OP-1042', 'SOP-L2-S32', '4', '2026-02-16'],
      ['OP-1043', 'SOP-L2-S32', '4', '2026-02-18'],
    ],
  },
};

export const KINDS = Object.keys(FORMATS);

/** CSV text of a format's template: the header and its example rows. */
export function templateCsv(kind) {
  const f = FORMATS[kind];
  return [f.columns, ...f.example].map((r) => r.join(',')).join('\n') + '\n';
}

// ---------- header ----------

/**
 * Reads a header line. Column names are matched without regard to case or surrounding spaces.
 * Returns { index: { column: position }, ignored: [names], errors: [messages] }.
 */
export function readHeader(kind, fields) {
  const f = FORMATS[kind];
  const errors = [];
  const index = {};
  const ignored = [];
  const seen = new Set();
  fields.forEach((raw, pos) => {
    const name = String(raw).trim().toLowerCase();
    if (!name) return;
    if (seen.has(name)) {
      errors.push(`column "${name}" appears twice`);
      return;
    }
    seen.add(name);
    if (f.columns.includes(name)) index[name] = pos;
    else ignored.push(name);
  });
  const missing = f.columns.filter((c) => !(c in index));
  if (missing.length) {
    errors.push(
      `missing column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}. ` +
        `A ${f.label.toLowerCase()} file needs: ${f.columns.join(', ')}`,
    );
  }
  return { index, ignored, errors };
}

/** Reads the header from the raw header line of a file. */
export function readHeaderLine(kind, headerLine) {
  const p = parseLine(stripBom(headerLine ?? ''));
  if (p.error) return { index: {}, ignored: [], errors: [`header line: ${p.error}`] };
  return readHeader(kind, p.fields);
}

// ---------- field checks ----------

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Parses YYYY-MM-DD into a real calendar date. Returns { date } or { error }. */
export function parseIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return { error: 'is not a date in the form YYYY-MM-DD' };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    return { error: 'is not a real calendar date' };
  }
  if (y < 2000 || y > 2100) return { error: 'is outside the years 2000 to 2100' };
  return { date: value, time: t, weekday: back.getUTCDay() };
}

function isoFromTime(t) {
  return new Date(t).toISOString().slice(0, 10);
}

/** L2_S32 style station code, normalised (upper case, no leading zeros). */
export function parseStationCode(value) {
  const m = /^L(\d{1,3})_S(\d{1,4})$/i.exec(value);
  if (!m) return { error: 'is not a station code like L2_S32 (line number, underscore, station number)' };
  const line = Number(m[1]);
  const station = Number(m[2]);
  return { code: `L${line}_S${station}`, lineCode: `L${line}` };
}

function parseCount(value) {
  if (value === '') return { error: 'is empty' };
  if (/^-\s*\d+(\.\d+)?$/.test(value)) return { error: 'is negative' };
  if (!/^\d+$/.test(value)) return { error: 'is not a whole number' };
  const n = Number(value);
  if (n > MAX_COUNT) return { error: `is more than ${MAX_COUNT.toLocaleString('en-US')}` };
  return { n };
}

const SHIFT_RE = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9_.-]{0,63}$/;
const OPERATOR_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', '']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0']);

// ---------- rows ----------

/**
 * Checks one data row. fields are the parsed CSV fields, index comes from readHeader, line is the
 * file line number, today is YYYY-MM-DD (for "not in the future" checks).
 * Returns { row, errors }: row is null when there are errors.
 */
export function parseRow(kind, fields, index, line, today) {
  const errors = [];
  const get = (col) => String(fields[index[col]] ?? '').trim();
  // Both return undefined, so a field that failed never yields a value.
  const fail = (column, value, message) => {
    errors.push({ line, column, value, message: `${column} "${value}" ${message}` });
    return undefined;
  };
  const failEmpty = (column) => {
    errors.push({ line, column, value: '', message: `${column} is empty` });
    return undefined;
  };

  const station = (col) => {
    const v = get(col);
    if (!v) return failEmpty(col);
    const r = parseStationCode(v);
    if (r.error) return fail(col, v, r.error);
    return r;
  };
  const weekStart = (col) => {
    const v = get(col);
    if (!v) return failEmpty(col);
    const r = parseIsoDate(v);
    if (r.error) return fail(col, v, r.error);
    if (r.weekday !== 1) {
      const monday = isoFromTime(r.time - ((r.weekday + 6) % 7) * 86_400_000);
      return fail(col, v, `is a ${WEEKDAYS[r.weekday]}; use the Monday that starts the week (${monday})`);
    }
    return r.date;
  };
  const shift = (col) => {
    const v = get(col);
    if (!v) return failEmpty(col);
    const s = v.toUpperCase();
    if (!SHIFT_RE.test(s)) return fail(col, v, 'is not a shift name (letters and digits, up to 16, such as A or B)');
    return s;
  };
  const count = (col) => {
    const v = get(col);
    const r = parseCount(v);
    if (r.error) return r.error === 'is empty' ? failEmpty(col) : fail(col, v, r.error);
    return r.n;
  };
  const code = (col, what) => {
    const v = get(col);
    if (!v) return failEmpty(col);
    const s = v.toUpperCase();
    if (!CODE_RE.test(s)) return fail(col, v, `is not a ${what} (letters, digits, - _ . and no spaces)`);
    return s;
  };
  const operator = (col) => {
    const v = get(col);
    if (!v) return failEmpty(col);
    if (!OPERATOR_RE.test(v)) {
      return fail(col, v, 'is not an operator ID such as OP-1042 (letters, digits, - _ . and no spaces; names are not stored)');
    }
    return v.toUpperCase();
  };

  let row = null;
  if (kind === 'line') {
    const st = station('station_code');
    const week = weekStart('week_start');
    const sh = shift('shift');
    const parts = count('parts');
    const defects = count('defects');
    if (parts !== undefined && defects !== undefined && defects > parts) {
      errors.push({ line, column: 'defects', value: String(defects), message: `defects (${defects}) is more than parts (${parts})` });
    }
    if (!errors.length) row = { line, station: st.code, lineCode: st.lineCode, week, shift: sh, parts, defects };
  } else if (kind === 'defects') {
    const st = station('station_code');
    const week = weekStart('week_start');
    const sh = shift('shift');
    const dc = code('defect_code', 'defect code');
    const defects = count('defects');
    if (!errors.length) row = { line, station: st.code, week, shift: sh, defectCode: dc, defects };
  } else if (kind === 'roster') {
    const op = operator('operator_id');
    const st = station('station_code');
    const sh = shift('shift');
    const v = get('active').toLowerCase();
    let active;
    if (TRUE_WORDS.has(v)) active = true;
    else if (FALSE_WORDS.has(v)) active = false;
    else fail('active', get('active'), 'is not true or false');
    if (!errors.length) row = { line, operator: op, station: st.code, shift: sh, active };
  } else if (kind === 'training') {
    const op = operator('operator_id');
    const sop = code('sop_code', 'SOP code');
    const vRaw = get('sop_version');
    let version;
    if (!vRaw) failEmpty('sop_version');
    else if (!/^\d+$/.test(vRaw) || Number(vRaw) < 1 || Number(vRaw) > 100_000) {
      fail('sop_version', vRaw, 'is not a version number (1, 2, 3 …)');
    } else version = Number(vRaw);
    const doneRaw = get('completed_on');
    let completedOn;
    if (!doneRaw) failEmpty('completed_on');
    else {
      const r = parseIsoDate(doneRaw);
      if (r.error) fail('completed_on', doneRaw, r.error);
      else if (today && r.date > today) fail('completed_on', doneRaw, `is in the future (today is ${today})`);
      else completedOn = r.date;
    }
    if (!errors.length) row = { line, operator: op, sop, version, completedOn };
  } else {
    throw new Error(`Unknown import kind: ${kind}`);
  }
  return { row, errors };
}

/**
 * Parses and checks the data lines of one chunk. Blank lines (or lines of only commas) are skipped.
 * Returns { rows, errors, count } where count is the number of non-blank data lines.
 */
export function parseChunk(kind, index, firstLine, text, today) {
  const rows = [];
  const errors = [];
  let count = 0;
  splitLines(text).forEach((text1, i) => {
    const line = firstLine + i;
    if (isBlank(text1)) return;
    count += 1;
    const p = parseLine(text1);
    if (p.error) {
      errors.push({ line, column: '', value: '', message: p.error });
      return;
    }
    const r = parseRow(kind, p.fields, index, line, today);
    if (r.row) rows.push(r.row);
    errors.push(...r.errors);
  });
  return { rows, errors, count };
}

// ---------- whole-file checks ----------

export const shiftKey = (station, week, shift) => `${station}|${week}|${shift}`;

/** The key that must be unique within a file, and its wording in a duplicate-row message. */
function rowKey(kind, r) {
  switch (kind) {
    case 'line':
      return [shiftKey(r.station, r.week, r.shift), 'station, week and shift'];
    case 'defects':
      return [`${shiftKey(r.station, r.week, r.shift)}|${r.defectCode}`, 'station, week, shift and defect code'];
    case 'roster':
      return [`${r.operator}|${r.station}|${r.shift}`, 'operator, station and shift'];
    case 'training':
      return [`${r.operator}|${r.sop}|${r.version}`, 'operator, SOP and version'];
    default:
      throw new Error(`Unknown import kind: ${kind}`);
  }
}

/**
 * Checks across rows and against what is already stored. ctx holds:
 *   line:     codedSums  Map(shiftKey -> sum of stored defect codes)
 *   defects:  stations   Set(station codes), production Map(shiftKey -> { parts, defects })
 *   roster:   stations   Set(station codes)
 *   training: operators  Set(operator ids on the roster)
 * Returns a list of errors ({ line, column, value, message }).
 */
export function checkRows(kind, rows, ctx = {}) {
  const errors = [];
  const firstLine = new Map();
  for (const r of rows) {
    const [key, what] = rowKey(kind, r);
    if (firstLine.has(key)) {
      errors.push({ line: r.line, column: '', value: '', message: `same ${what} as line ${firstLine.get(key)}` });
    } else firstLine.set(key, r.line);
  }

  if (kind === 'line') {
    const coded = ctx.codedSums ?? new Map();
    for (const r of rows) {
      const sum = coded.get(shiftKey(r.station, r.week, r.shift));
      if (sum !== undefined && r.defects < sum) {
        errors.push({
          line: r.line, column: 'defects', value: String(r.defects),
          message: `defects (${r.defects}) is less than the ${sum} already broken down by defect code for ${r.station} ${r.week} shift ${r.shift}; import the new defect codes first or fix the total`,
        });
      }
    }
  } else if (kind === 'defects') {
    const stations = ctx.stations ?? new Set();
    const production = ctx.production ?? new Map();
    const groups = new Map();
    for (const r of rows) {
      if (!stations.has(r.station)) {
        errors.push({ line: r.line, column: 'station_code', value: r.station, message: `station_code "${r.station}" is unknown; import line data for it first` });
        continue;
      }
      const key = shiftKey(r.station, r.week, r.shift);
      if (!production.has(key)) {
        errors.push({ line: r.line, column: '', value: '', message: `no line data for ${r.station} ${r.week} shift ${r.shift}; import line data first` });
        continue;
      }
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    for (const [key, group] of groups) {
      const total = production.get(key);
      const sum = group.reduce((s, r) => s + r.defects, 0);
      if (sum > total.defects) {
        const last = group[group.length - 1];
        errors.push({
          line: last.line, column: 'defects', value: String(sum),
          message: `defect codes for ${last.station} ${last.week} shift ${last.shift} add up to ${sum} (lines ${group.map((g) => g.line).join(', ')}), more than its ${total.defects} defects in the line data (${total.parts} parts)`,
        });
      }
    }
  } else if (kind === 'roster') {
    const stations = ctx.stations ?? new Set();
    for (const r of rows) {
      if (!stations.has(r.station)) {
        errors.push({ line: r.line, column: 'station_code', value: r.station, message: `station_code "${r.station}" is unknown; import line data for it first` });
      }
    }
  } else if (kind === 'training') {
    const operators = ctx.operators ?? new Set();
    for (const r of rows) {
      if (!operators.has(r.operator)) {
        errors.push({ line: r.line, column: 'operator_id', value: r.operator, message: `operator_id "${r.operator}" is not on the roster; import the roster first` });
      }
    }
  }
  return errors;
}

/** Sorts errors by line (file-level errors, line 0, first). */
export function sortErrors(errors) {
  return [...errors].sort((a, b) => a.line - b.line);
}

// ---------- roster replace ----------

export const ROSTER_MODES = Object.freeze({ ADD: 'ADD', REPLACE: 'REPLACE' });

/**
 * "Replace roster": the stored operators that the file no longer lists, to be marked inactive.
 * Only active, non-demo rows (the demo factory's roster is the demo's own). rows: the file's rows
 * ({ operator, station, shift }); stored: loadRoster() rows; codeOf: Map(stationId -> code).
 * Returns [{ operator, stationId, shift }].
 */
export function rosterToDeactivate(rows, stored, codeOf) {
  const inFile = new Set(rows.map((r) => `${r.operator}|${r.station}|${r.shift}`));
  return stored
    .filter((r) => r.active && !r.demo && !inFile.has(`${r.operator}|${codeOf.get(r.stationId)}|${r.shift}`))
    .map((r) => ({ operator: r.operator, stationId: r.stationId, shift: r.shift }));
}

// ---------- corrected weeks ----------

/**
 * The stored station-weeks a line or defects import changes (not new weeks): detection checks them
 * again. codes: the defect codes whose numbers changed, or null when a line data row changed
 * (every code's rate at the station moves). Returns [{ station, week, codes }] sorted by station and week.
 */
export function correctedWeeks(kind, rows, existing) {
  const out = new Map();
  const add = (station, week, codes) => {
    const k = `${station}|${week}`;
    const prev = out.get(k);
    if (!prev) out.set(k, { station, week, codes: codes ? [...codes] : null });
    else if (prev.codes && codes) prev.codes = [...new Set([...prev.codes, ...codes])].sort();
    else prev.codes = null;
  };
  if (kind === 'line') {
    for (const r of rows) {
      const e = existing.get(shiftKey(r.station, r.week, r.shift));
      if (!e) continue;
      // Parts or the total changed: every code's rate at the station moves (uncoded defects count as QC_FAIL).
      if (e.parts !== r.parts || e.defects !== r.defects) add(r.station, r.week, null);
    }
  } else if (kind === 'defects') {
    const groups = new Map();
    for (const r of rows) {
      const k = shiftKey(r.station, r.week, r.shift);
      if (!groups.has(k)) groups.set(k, { station: r.station, week: r.week, codes: new Map() });
      groups.get(k).codes.set(r.defectCode, r.defects);
    }
    for (const [k, g] of groups) {
      const before = existing.get(k);
      if (!before || !before.size) continue;
      const changed = new Set();
      for (const [code, n] of g.codes) if (before.has(code) && before.get(code) !== n) changed.add(code);
      for (const code of before.keys()) if (!g.codes.has(code)) changed.add(code);
      if (changed.size) add(g.station, g.week, [...changed].sort());
    }
  }
  return [...out.values()].sort((a, b) => (a.station === b.station ? (a.week < b.week ? -1 : 1) : (a.station < b.station ? -1 : 1)));
}

// ---------- write plan ----------

/**
 * Compares the file with what is stored and decides what to write, so a re-import writes nothing and
 * the result can say how many rows were new, changed or unchanged. existing holds:
 *   line:     Map(shiftKey -> { parts, defects })
 *   defects:  Map(shiftKey -> Map(defectCode -> defects))
 *   roster:   Map(`${operator}|${station}|${shift}` -> active)
 *   training: Map(`${operator}|${sop}|${version}` -> completedOn)
 * Returns { write: rows to upsert, replaceKeys (defects only), counts: { new, changed, unchanged, removed } }.
 */
export function planWrite(kind, rows, existing = new Map(), unbatched = new Set()) {
  // unbatched: keys of stored rows with no batch (imported before batches existed). An unchanged
  // row with such a key is written again so it joins this import's batch ("claimed").
  const counts = { new: 0, changed: 0, unchanged: 0, removed: 0, claimed: 0 };
  const write = [];
  if (kind === 'defects') {
    const groups = new Map();
    for (const r of rows) {
      const key = shiftKey(r.station, r.week, r.shift);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const replaceKeys = [];
    for (const [key, group] of groups) {
      const before = existing.get(key) ?? new Map();
      let touched = false;
      for (const r of group) {
        if (!before.has(r.defectCode)) {
          counts.new += 1;
          touched = true;
        } else if (before.get(r.defectCode) !== r.defects) {
          counts.changed += 1;
          touched = true;
        } else counts.unchanged += 1;
      }
      const inFile = new Set(group.map((r) => r.defectCode));
      const removed = [...before.keys()].filter((c) => !inFile.has(c)).length;
      counts.removed += removed;
      if (touched || removed) {
        replaceKeys.push(key);
        write.push(...group);
      } else if (unbatched.has(key)) {
        counts.claimed += group.length;
        replaceKeys.push(key);
        write.push(...group);
      }
    }
    return { write, replaceKeys, counts };
  }

  for (const r of rows) {
    let key;
    let same;
    if (kind === 'line') {
      key = shiftKey(r.station, r.week, r.shift);
      same = (e) => e.parts === r.parts && e.defects === r.defects;
    } else if (kind === 'roster') {
      key = `${r.operator}|${r.station}|${r.shift}`;
      same = (e) => e === r.active;
    } else if (kind === 'training') {
      key = `${r.operator}|${r.sop}|${r.version}`;
      same = (e) => e === r.completedOn;
    } else throw new Error(`Unknown import kind: ${kind}`);
    if (!existing.has(key)) {
      counts.new += 1;
      write.push(r);
    } else if (!same(existing.get(key))) {
      counts.changed += 1;
      write.push(r);
    } else {
      counts.unchanged += 1;
      if (unbatched.has(key)) {
        counts.claimed += 1;
        write.push(r);
      }
    }
  }
  return { write, replaceKeys: [], counts };
}
