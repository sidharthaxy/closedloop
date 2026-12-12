// The CSV import from start to finish, offline: the browser's chunking, the resolver checks, the
// queue consumer and the write, against an in-memory stand-in for src/db/importQueries.js.

import { describe, expect, it } from 'vitest';
import { chunkLines, splitLines, stripBom } from '../src/engine/csv.js';
import { acceptChunk, importChunkJob, startImport, MAX_EVENT_BYTES } from '../src/jobs/importCsv.js';
import {
  badLineDataCsv, defectsCsv, lineDataCsv, rosterCsv, trainingCsv,
} from '../scripts/make-sample-csv.mjs';

const TODAY = '2026-12-12';
const BROWSER_CHUNK_BYTES = 64_000; // what the Data tab uses

function fakeDb() {
  const t = {
    imports: new Map(), chunks: new Map(), lines: [], stations: [],
    production: new Map(), defects: new Map(), roster: new Map(), training: new Map(),
  };
  const pk = (...a) => a.join('|');
  const db = {
    t,
    writes: 0,
    async createImport({ id, kind, fileName, header, totalChunks, createdBy }) {
      t.imports.set(id, {
        id, kind, file_name: fileName, header, status: 'RECEIVING', total_chunks: totalChunks, chunks_received: 0,
        rows_total: 0, rows_to_write: 0, rows_written: 0, error_count: 0, errors_json: null, message: null, created_by: createdBy,
      });
    },
    async updateImport(id, fields) { Object.assign(t.imports.get(id), fields); },
    async getImport(id) { const r = t.imports.get(id); return r ? { ...r } : null; },
    async putChunk(importId, seq, firstLine, body) { t.chunks.set(pk(importId, seq), { importId, seq, firstLine, body }); },
    async countChunks(importId) { return [...t.chunks.values()].filter((c) => c.importId === importId).length; },
    async loadChunks(importId) {
      return [...t.chunks.values()].filter((c) => c.importId === importId).sort((a, b) => a.seq - b.seq);
    },
    async deleteChunks(importId) { for (const [k, c] of t.chunks) if (c.importId === importId) t.chunks.delete(k); },
    async loadLines() { return t.lines.map((l) => ({ ...l })); },
    async loadStations() { return t.stations.map((s) => ({ ...s })); },
    async insertLines(rows) { t.lines.push(...rows); },
    async insertStations(rows) { t.stations.push(...rows); },
    async loadProduction(ids, from, to) {
      return [...t.production.values()].filter((p) => ids.includes(p.stationId) && p.week >= from && p.week <= to);
    },
    async loadDefects(ids, from, to) {
      return [...t.defects.values()].filter((d) => ids.includes(d.stationId) && d.week >= from && d.week <= to);
    },
    async upsertProduction(rows) {
      db.writes += 1;
      for (const r of rows) t.production.set(pk(r.stationId, r.week, r.shift), { stationId: r.stationId, week: r.week, shift: r.shift, parts: r.parts, defects: r.defects });
    },
    async replaceDefects(keys, rows) {
      db.writes += 1;
      for (const k of keys) {
        for (const [key, d] of t.defects) if (d.stationId === k.stationId && d.week === k.week && d.shift === k.shift) t.defects.delete(key);
      }
      for (const r of rows) t.defects.set(pk(r.stationId, r.week, r.shift, r.defectCode), { stationId: r.stationId, week: r.week, shift: r.shift, defectCode: r.defectCode, defects: r.defects });
    },
    async loadRoster() { return [...t.roster.values()]; },
    async upsertRoster(rows) {
      db.writes += 1;
      for (const r of rows) t.roster.set(pk(r.operator, r.stationId, r.shift), { operator: r.operator, stationId: r.stationId, shift: r.shift, active: r.active });
    },
    async loadTraining() { return [...t.training.values()]; },
    async upsertTraining(rows) {
      db.writes += 1;
      for (const r of rows) t.training.set(pk(r.operator, r.sop, r.version), { operator: r.operator, sop: r.sop, version: r.version, completedOn: r.completedOn });
    },
  };
  return db;
}

/** Does what the Data tab and resolver do, then runs the queued events (in a shuffled order). */
async function importFile(db, kind, csvText, { order = 'shuffled' } = {}) {
  const lines = splitLines(stripBom(csvText));
  const [header, ...data] = lines;
  const chunks = chunkLines(data, 2, BROWSER_CHUNK_BYTES);
  const started = await startImport({ kind, fileName: `${kind}.csv`, header, totalChunks: chunks.length }, 'acc-1', db);
  expect(started.error).toBeUndefined();
  const events = [];
  for (const [seq, c] of chunks.entries()) {
    const r = await acceptChunk({ importId: started.importId, seq, firstLine: c.firstLine, text: c.text }, db);
    expect(r.error).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(r.event))).toBeLessThanOrEqual(MAX_EVENT_BYTES);
    events.push(r.event);
  }
  if (order === 'shuffled') events.reverse();
  for (const e of events) await importChunkJob(e, db, TODAY);
  const row = await db.getImport(started.importId);
  return { ...row, chunks: chunks.length, errors: row.errors_json ? JSON.parse(row.errors_json) : [] };
}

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
