// The CSV import from start to finish, offline: the browser's chunking, the resolver checks, the
// queue consumer and the write, against an in-memory stand-in for src/db/importQueries.js.

import { describe, expect, it } from 'vitest';
import { chunkLines, splitLines, stripBom } from '../src/engine/csv.js';
import { acceptChunk, importChunkJob, startImport } from '../src/jobs/importCsv.js';
import { BROWSER_CHUNK_BYTES, TODAY, fakeDb, importFile } from './helpers/importHarness.js';
import {
  badLineDataCsv, defectsCsv, lineDataCsv, rosterCsv, trainingCsv,
} from '../scripts/make-sample-csv.mjs';

describe('importing the 5,000-row line data file', () => {
  it('imports every row in several queue-sized chunks and creates the stations', async () => {
    const db = fakeDb();
    const r = await importFile(db, 'line', lineDataCsv());
    expect(r.chunks).toBeGreaterThan(1);
    expect(r.status).toBe('DONE');
    expect(r.rows_total).toBe(5000);
    expect(r.rows_new).toBe(5000);
    expect(r.rows_written).toBe(5000);
    expect(r.stations_created).toBe(25);
    expect(db.t.production.size).toBe(5000);
    expect(db.t.lines.map((l) => l.code).sort()).toEqual(['L5', 'L6']);
    expect(db.t.chunks.size).toBe(0); // staging cleaned up
    expect(r.message).toBe('5,000 rows checked: 5,000 new, 0 changed, 0 unchanged. 25 new stations created.');
  });

  it('a second import of the same file adds nothing and writes nothing', async () => {
    const db = fakeDb();
    await importFile(db, 'line', lineDataCsv());
    const writesBefore = db.writes;
    const r = await importFile(db, 'line', lineDataCsv(), { order: 'in-order' });
    expect(r.status).toBe('DONE');
    expect([r.rows_new, r.rows_changed, r.rows_unchanged, r.rows_written]).toEqual([0, 0, 5000, 0]);
    expect(r.stations_created).toBe(0);
    expect(db.writes).toBe(writesBefore);
    expect(db.t.production.size).toBe(5000);
    expect(db.t.stations.length).toBe(25);
  });

  it('a retried chunk event changes nothing', async () => {
    const db = fakeDb();
    const csv = lineDataCsv();
    const [header, ...data] = splitLines(csv);
    const chunks = chunkLines(data, 2, BROWSER_CHUNK_BYTES);
    const { importId } = await startImport({ kind: 'line', header, totalChunks: chunks.length }, 'acc-1', db);
    const events = [];
    for (const [seq, c] of chunks.entries()) events.push((await acceptChunk({ importId, seq, firstLine: c.firstLine, text: c.text }, db)).event);
    await importChunkJob(events[0], db, TODAY);
    await importChunkJob(events[0], db, TODAY); // delivered twice
    for (const e of events.slice(1)) await importChunkJob(e, db, TODAY);
    await importChunkJob(events[1], db, TODAY); // late duplicate after the import finished
    const r = await db.getImport(importId);
    expect(r.status).toBe('DONE');
    expect(db.t.production.size).toBe(5000);
  });
});

describe('rejecting a bad file', () => {
  it('lists every bad row and imports nothing', async () => {
    const db = fakeDb();
    const r = await importFile(db, 'line', badLineDataCsv());
    expect(r.status).toBe('REJECTED');
    expect(db.t.production.size).toBe(0);
    expect(db.t.stations.length).toBe(0);
    expect(r.errors.map((e) => e.line)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.errors.map((e) => e.message)).toEqual([
      'station_code "Station 7" is not a station code like L2_S32 (line number, underscore, station number)',
      'week_start "2025-01-08" is a Wednesday; use the Monday that starts the week (2025-01-06)',
      'week_start "2025-02-30" is not a real calendar date',
      'parts "-40" is negative',
      'defects (1200) is more than parts (1000)',
      'defects "2.5" is not a whole number',
      'same station, week and shift as line 2',
      'shift is empty',
    ]);
    expect(r.message).toBe('8 problems on 8 lines. Nothing was imported; fix the file and import it again.');
  });

  it('a file with only a header is rejected at the start', async () => {
    const r = await startImport({ kind: 'line', header: 'station_code,week_start,shift,parts,defects', totalChunks: 0 }, 'a', fakeDb());
    expect(r.error).toMatch(/no data rows/);
  });

  it('a wrong header is rejected at the start', async () => {
    const r = await startImport({ kind: 'roster', header: 'name,station,shift', totalChunks: 1 }, 'a', fakeDb());
    expect(r.error).toMatch(/missing columns operator_id, station_code, active/);
  });
});

describe('defects, roster and training files', () => {
  it('import in order after the line data, and re-import as unchanged', async () => {
    const db = fakeDb();
    expect((await importFile(db, 'line', lineDataCsv())).status).toBe('DONE');

    const d1 = await importFile(db, 'defects', defectsCsv());
    expect(d1.status).toBe('DONE');
    expect(d1.rows_new).toBe(d1.rows_total);
    expect(db.t.defects.size).toBe(d1.rows_total);
    const d2 = await importFile(db, 'defects', defectsCsv());
    expect([d2.rows_new, d2.rows_unchanged, d2.rows_written]).toEqual([0, d1.rows_total, 0]);

    const r1 = await importFile(db, 'roster', rosterCsv());
    expect(r1.status).toBe('DONE');
    expect(r1.rows_new).toBe(200);
    expect([...db.t.roster.values()].filter((x) => !x.active).length).toBe(25);

    const t1 = await importFile(db, 'training', trainingCsv());
    expect(t1.status).toBe('DONE');
    expect(t1.rows_new).toBe(5);
    expect((await importFile(db, 'training', trainingCsv())).rows_unchanged).toBe(5);
  });

  it('refuses defect codes and roster rows for unknown stations, and training for unknown operators', async () => {
    const db = fakeDb();
    const d = await importFile(db, 'defects', 'station_code,week_start,shift,defect_code,defects\nL5_S1,2025-01-06,A,X,1\n');
    expect(d.status).toBe('REJECTED');
    expect(d.errors[0].message).toMatch(/unknown; import line data for it first/);
    const r = await importFile(db, 'roster', 'operator_id,station_code,shift,active\nOP-1,L5_S1,A,true\n');
    expect(r.errors[0].message).toMatch(/unknown; import line data/);
    const t = await importFile(db, 'training', 'operator_id,sop_code,sop_version,completed_on\nOP-1,SOP-A,1,2026-01-05\n');
    expect(t.errors[0].message).toMatch(/not on the roster/);
  });

  it('will not lower a line data total below its defect codes', async () => {
    const db = fakeDb();
    await importFile(db, 'line', 'station_code,week_start,shift,parts,defects\nL5_S1,2025-01-06,A,1000,10\n');
    await importFile(db, 'defects', 'station_code,week_start,shift,defect_code,defects\nL5_S1,2025-01-06,A,X,8\n');
    const r = await importFile(db, 'line', 'station_code,week_start,shift,parts,defects\nL5_S1,2025-01-06,A,1000,6\n');
    expect(r.status).toBe('REJECTED');
    expect(r.errors[0].message).toMatch(/less than the 8 already broken down/);
    expect([...db.t.production.values()][0].defects).toBe(10);
  });
});

describe('failures', () => {
  it('marks the import FAILED after the last retry and stops', async () => {
    const db = fakeDb();
    const { importId } = await startImport({ kind: 'line', header: 'station_code,week_start,shift,parts,defects', totalChunks: 1 }, 'a', db);
    const { event } = await acceptChunk({ importId, seq: 0, firstLine: 2, text: 'L5_S1,2025-01-06,A,1000,10' }, db);
    db.loadStations = async () => { throw new Error('database unavailable'); };
    await expect(importChunkJob(event, db, TODAY)).rejects.toThrow(/database unavailable/);
    expect((await db.getImport(importId)).message).toMatch(/Retrying/);
    await importChunkJob({ ...event, retryCount: 3 }, db, TODAY);
    const r = await db.getImport(importId);
    expect(r.status).toBe('FAILED');
    expect(db.t.production.size).toBe(0);
  });

  it('refuses chunks out of range or for a finished import', async () => {
    const db = fakeDb();
    const { importId } = await startImport({ kind: 'line', header: 'station_code,week_start,shift,parts,defects', totalChunks: 1 }, 'a', db);
    expect((await acceptChunk({ importId, seq: 1, firstLine: 2, text: 'x' }, db)).error).toMatch(/out of range/);
    expect((await acceptChunk({ importId: 'nope', seq: 0, firstLine: 2, text: 'x' }, db)).error).toMatch(/Unknown import/);
    const { event } = await acceptChunk({ importId, seq: 0, firstLine: 2, text: 'L5_S1,2025-01-06,A,1000,10' }, db);
    await importChunkJob(event, db, TODAY);
    expect((await acceptChunk({ importId, seq: 0, firstLine: 2, text: 'x' }, db)).error).toMatch(/already done/);
  });
});

describe('roster: Add or update, or Replace roster', () => {
  const header = 'operator_id,station_code,shift,active';
  const setup = async () => {
    const db = fakeDb();
    await importFile(db, 'line', 'station_code,week_start,shift,parts,defects\nL5_S1,2025-01-06,A,1000,10\nL5_S1,2025-01-06,B,1000,10\n');
    await importFile(db, 'roster', `${header}\nOP-1,L5_S1,A,true\nOP-2,L5_S1,A,true\nOP-3,L5_S1,B,true\n`);
    return db;
  };
  const active = (db) => [...db.t.roster.values()].filter((r) => r.active).map((r) => r.operator).sort();

  it('Add or update (the default) leaves operators missing from the file as they are', async () => {
    const db = await setup();
    const r = await importFile(db, 'roster', `${header}\nOP-1,L5_S1,A,true\n`);
    expect(r.status).toBe('DONE');
    expect(r.mode).toBe('ADD');
    expect(active(db)).toEqual(['OP-1', 'OP-2', 'OP-3']);
  });

  it('Replace roster makes the missing operators inactive, keeps their rows, and says how many', async () => {
    const db = await setup();
    const r = await importFile(db, 'roster', `${header}\nOP-1,L5_S1,A,true\nOP-4,L5_S1,B,true\n`, { mode: 'REPLACE' });
    expect(r.status).toBe('DONE');
    expect(active(db)).toEqual(['OP-1', 'OP-4']);
    expect(db.t.roster.size).toBe(4); // history kept, nothing deleted
    expect(r.message).toMatch(/2 operators not in the file marked inactive/);
  });

  it('the check before confirming reports how many would become inactive, and writes nothing', async () => {
    const db = await setup();
    const r = await importFile(db, 'roster', `${header}\nOP-1,L5_S1,A,true\n`, { mode: 'REPLACE', checkOnly: true });
    expect(r.status).toBe('CHECKED');
    expect(JSON.parse(r.message).deactivate).toBe(2);
    expect(active(db)).toEqual(['OP-1', 'OP-2', 'OP-3']);
  });

  it('never touches the demo factory roster, and Undo brings the operators back', async () => {
    const db = await setup();
    db.t.roster.set('OP-D|demo', { operator: 'OP-D', stationId: [...db.t.roster.values()][0].stationId, shift: 'A', active: true, demo: true, batchId: 'demo' });
    const r = await importFile(db, 'roster', `${header}\nOP-1,L5_S1,A,true\n`, { mode: 'REPLACE' });
    expect(active(db)).toEqual(['OP-1', 'OP-D']);
    expect(await db.reactivateRoster(r.batch_id)).toBe(2);
    expect(active(db)).toEqual(['OP-1', 'OP-2', 'OP-3', 'OP-D']);
  });

  it('only a roster import can choose a mode', async () => {
    const r = await startImport({ kind: 'line', header: 'station_code,week_start,shift,parts,defects', totalChunks: 1, mode: 'REPLACE' }, 'a', fakeDb());
    expect(r.error).toMatch(/Only a roster import/);
  });
});
