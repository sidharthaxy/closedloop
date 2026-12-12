import { describe, expect, it } from 'vitest';
import {
  FORMATS, KINDS, checkRows, parseChunk, parseIsoDate, parseStationCode, planWrite, readHeaderLine,
  shiftKey, templateCsv,
} from '../src/engine/importFormats.js';

const TODAY = '2026-12-12';

function parse(kind, body, header = FORMATS[kind].columns.join(',')) {
  const h = readHeaderLine(kind, header);
  expect(h.errors).toEqual([]);
  return parseChunk(kind, h.index, 2, body, TODAY);
}

const messages = (errors) => errors.map((e) => `${e.line}: ${e.message}`);

describe('templates', () => {
  it('every template parses cleanly with its own format', () => {
    for (const kind of KINDS) {
      const [header, ...rest] = templateCsv(kind).trim().split('\n');
      const h = readHeaderLine(kind, header);
      expect(h.errors).toEqual([]);
      const r = parseChunk(kind, h.index, 2, rest.join('\n'), TODAY);
      expect(r.errors).toEqual([]);
      expect(r.rows.length).toBe(FORMATS[kind].example.length);
    }
  });
});

describe('header', () => {
  it('matches columns in any order and case, and lists extra columns', () => {
    const h = readHeaderLine('line', '﻿ Defects ,PARTS,shift,week_start,station_code,comment');
    expect(h.errors).toEqual([]);
    expect(h.index).toEqual({ defects: 0, parts: 1, shift: 2, week_start: 3, station_code: 4 });
    expect(h.ignored).toEqual(['comment']);
  });

  it('names missing and repeated columns', () => {
    expect(readHeaderLine('line', 'station_code,week_start,shift').errors[0]).toMatch(/missing columns parts, defects/);
    expect(readHeaderLine('roster', 'operator_id,operator_id,station_code,shift,active').errors[0]).toMatch(/appears twice/);
  });
});

describe('fields', () => {
  it('reads dates strictly', () => {
    expect(parseIsoDate('2026-03-02').weekday).toBe(1);
    expect(parseIsoDate('2026-02-30').error).toMatch(/real calendar date/);
    expect(parseIsoDate('02/03/2026').error).toMatch(/YYYY-MM-DD/);
    expect(parseIsoDate('1999-12-27').error).toMatch(/2000 to 2100/);
  });

  it('normalises station codes', () => {
    expect(parseStationCode('l02_s032')).toEqual({ code: 'L2_S32', lineCode: 'L2' });
    expect(parseStationCode('L0_S0')).toEqual({ code: 'L0_S0', lineCode: 'L0' });
    expect(parseStationCode('L2_S32_F100').error).toBeTruthy();
    expect(parseStationCode('Station 32').error).toBeTruthy();
  });
});

describe('line data rows', () => {
  it('accepts good rows and normalises them', () => {
    const r = parse('line', 'l2_s32, 2026-03-02 ,b,1104,31\nL2_S33,2026-03-02,A,0,0');
    expect(r.errors).toEqual([]);
    expect(r.rows[0]).toEqual({ line: 2, station: 'L2_S32', lineCode: 'L2', week: '2026-03-02', shift: 'B', parts: 1104, defects: 31 });
    expect(r.rows[1].parts).toBe(0);
  });

  it('gives one clear error per problem, with the file line number', () => {
    const body = [
      'L2_S32,2026-03-02,A,100,5', //        line 2 ok
      'Station32,2026-03-02,A,100,5', //     line 3 bad station
      'L2_S32,2026-03-04,A,100,5', //        line 4 not a Monday
      'L2_S32,2026-13-02,A,100,5', //        line 5 bad date
      'L2_S32,2026-03-02,A,-100,5', //       line 6 negative parts
      'L2_S32,2026-03-02,A,100,6.5', //      line 7 not whole
      'L2_S32,2026-03-02,A,100,101', //      line 8 defects > parts
      'L2_S32,2026-03-02,,100,', //          line 9 two empty fields
      '', //                                 line 10 blank, skipped
      '"L2_S32,2026-03-02,A,100,5', //       line 11 broken quote
    ].join('\n');
    const r = parse('line', body);
    expect(r.count).toBe(9);
    expect(r.rows.length).toBe(1);
    expect(messages(r.errors)).toEqual([
      '3: station_code "Station32" is not a station code like L2_S32 (line number, underscore, station number)',
      '4: week_start "2026-03-04" is a Wednesday; use the Monday that starts the week (2026-03-02)',
      '5: week_start "2026-13-02" is not a real calendar date',
      '6: parts "-100" is negative',
      '7: defects "6.5" is not a whole number',
      '8: defects (101) is more than parts (100)',
      '9: shift is empty',
      '9: defects is empty',
      '11: a quoted field is not closed (quoted fields cannot span lines)',
    ]);
  });
});

describe('roster and training rows', () => {
  it('rejects operator names and reads active flags', () => {
    const r = parse('roster', 'OP-1042,L2_S32,B,true\nRavi Kumar,L2_S32,B,yes\nOP-7,L2_S32,A,\nOP-8,L2_S32,A,maybe');
    expect(r.rows.map((x) => [x.operator, x.active])).toEqual([['OP-1042', true], ['OP-7', true]]);
    expect(messages(r.errors)).toEqual([
      '3: operator_id "Ravi Kumar" is not an operator ID such as OP-1042 (letters, digits, - _ . and no spaces; names are not stored)',
      '5: active "maybe" is not true or false',
    ]);
  });

  it('checks versions and completion dates', () => {
    const r = parse('training', 'OP-1,SOP-L2-S32,4,2026-02-16\nOP-2,SOP-L2-S32,0,2026-02-16\nOP-3,SOP-L2-S32,4,2027-01-01');
    expect(r.rows.length).toBe(1);
    expect(r.rows[0]).toEqual({ line: 2, operator: 'OP-1', sop: 'SOP-L2-S32', version: 4, completedOn: '2026-02-16' });
    expect(messages(r.errors)).toEqual([
      '3: sop_version "0" is not a version number (1, 2, 3 …)',
      '4: completed_on "2027-01-01" is in the future (today is 2026-12-12)',
    ]);
  });
});

describe('checkRows', () => {
  it('finds duplicate keys within a file', () => {
    const { rows } = parse('line', 'L2_S32,2026-03-02,A,100,5\nL2_S32,2026-03-02,B,100,5\nl2_s32,2026-03-02,a,90,4');
    expect(messages(checkRows('line', rows))).toEqual(['4: same station, week and shift as line 2']);
  });

  it('does not let new line data fall below the defects already broken down by code', () => {
    const { rows } = parse('line', 'L2_S32,2026-03-02,B,1104,20');
    const codedSums = new Map([[shiftKey('L2_S32', '2026-03-02', 'B'), 31]]);
    expect(checkRows('line', rows, { codedSums })[0].message).toMatch(/less than the 31 already broken down/);
  });

  it('checks defect codes against stations, line data and the total', () => {
    const { rows } = parse('defects', [
      'L2_S32,2026-03-02,B,TORQUE_LOW,24', //  line 2
      'L2_S32,2026-03-02,B,MISSING_CLIP,9', // line 3: 24 + 9 = 33 > 31
      'L9_S1,2026-03-02,B,X,1', //             line 4: unknown station
      'L2_S32,2026-03-09,B,X,1', //            line 5: no line data
      'L2_S32,2026-03-02,A,X,3', //            line 6: ok, 3 <= 9
    ].join('\n'));
    const ctx = {
      stations: new Set(['L2_S32']),
      production: new Map([
        [shiftKey('L2_S32', '2026-03-02', 'B'), { parts: 1104, defects: 31 }],
        [shiftKey('L2_S32', '2026-03-02', 'A'), { parts: 1180, defects: 9 }],
      ]),
    };
    expect(messages(checkRows('defects', rows, ctx))).toEqual([
      '4: station_code "L9_S1" is unknown; import line data for it first',
      '5: no line data for L2_S32 2026-03-09 shift B; import line data first',
      '3: defect codes for L2_S32 2026-03-02 shift B add up to 33 (lines 2, 3), more than its 31 defects in the line data (1104 parts)',
    ]);
  });

  it('needs roster stations and training operators to exist', () => {
    const roster = parse('roster', 'OP-1,L2_S32,B,true\nOP-2,L7_S1,B,true').rows;
    expect(messages(checkRows('roster', roster, { stations: new Set(['L2_S32']) }))).toEqual([
      '3: station_code "L7_S1" is unknown; import line data for it first',
    ]);
    const training = parse('training', 'OP-1,SOP-A,1,2026-01-05\nOP-9,SOP-A,1,2026-01-05').rows;
    expect(messages(checkRows('training', training, { operators: new Set(['OP-1']) }))).toEqual([
      '3: operator_id "OP-9" is not on the roster; import the roster first',
    ]);
  });
});

describe('planWrite', () => {
  it('counts new, changed and unchanged line data, and writes only what differs', () => {
    const { rows } = parse('line', 'L2_S32,2026-03-02,A,100,5\nL2_S32,2026-03-02,B,100,5\nL2_S32,2026-03-09,A,100,5');
    const existing = new Map([
      [shiftKey('L2_S32', '2026-03-02', 'A'), { parts: 100, defects: 5 }],
      [shiftKey('L2_S32', '2026-03-02', 'B'), { parts: 100, defects: 4 }],
    ]);
    const plan = planWrite('line', rows, existing);
    expect(plan.counts).toEqual({ new: 1, changed: 1, unchanged: 1, removed: 0, claimed: 0 });
    expect(plan.write.map((r) => r.line)).toEqual([3, 4]);
  });

  it('a second import of the same file writes nothing', () => {
    const { rows } = parse('line', 'L2_S32,2026-03-02,A,100,5\nL2_S32,2026-03-02,B,100,5');
    const first = planWrite('line', rows, new Map());
    const stored = new Map(first.write.map((r) => [shiftKey(r.station, r.week, r.shift), { parts: r.parts, defects: r.defects }]));
    const second = planWrite('line', rows, stored);
    expect(second.write).toEqual([]);
    expect(second.counts).toEqual({ new: 0, changed: 0, unchanged: 2, removed: 0, claimed: 0 });
  });

  it('replaces a defect breakdown only where it changed, counting codes that go away', () => {
    const { rows } = parse('defects', 'L2_S32,2026-03-02,B,TORQUE_LOW,24\nL2_S32,2026-03-02,A,X,3');
    const existing = new Map([
      [shiftKey('L2_S32', '2026-03-02', 'B'), new Map([['TORQUE_LOW', 24], ['MISSING_CLIP', 7]])],
      [shiftKey('L2_S32', '2026-03-02', 'A'), new Map([['X', 3]])],
    ]);
    const plan = planWrite('defects', rows, existing);
    expect(plan.counts).toEqual({ new: 0, changed: 0, unchanged: 2, removed: 1, claimed: 0 });
    expect(plan.replaceKeys).toEqual([shiftKey('L2_S32', '2026-03-02', 'B')]);
    expect(plan.write.map((r) => r.defectCode)).toEqual(['TORQUE_LOW']);
  });

  it('compares roster flags and training dates', () => {
    const roster = parse('roster', 'OP-1,L2_S32,B,true\nOP-2,L2_S32,B,false').rows;
    const r = planWrite('roster', roster, new Map([['OP-1|L2_S32|B', true], ['OP-2|L2_S32|B', true]]));
    expect(r.counts).toEqual({ new: 0, changed: 1, unchanged: 1, removed: 0, claimed: 0 });
    const training = parse('training', 'OP-1,SOP-A,1,2026-01-05').rows;
    expect(planWrite('training', training, new Map([['OP-1|SOP-A|1', '2026-01-05']])).write).toEqual([]);
  });
});
