// "Check files" then "Import N rows" (UI redesign): a checked import writes nothing until it is
// confirmed; a defects file is checked against the new line data checked with it.

import { describe, expect, it } from 'vitest';
import { cancelImport, confirmImport, importFinishJob } from '../src/jobs/importCsv.js';
import { detectJob, foundText } from '../src/jobs/detect.js';
import { fakeCapaJira, fakeDb, importFile, TODAY, withDetection } from './helpers/importHarness.js';
import { fixture } from '../scripts/make-m4-fixture.mjs';

describe('check files, then import', () => {
  it('checking writes nothing and reports rows, stations and new stations', async () => {
    const db = fakeDb();
    const line = await importFile(db, 'line', fixture.production(), { checkOnly: true, runDetection: false });
    expect(line.status).toBe('CHECKED');
    expect(db.t.production.size).toBe(0);
    expect(db.t.stations).toHaveLength(0);
    expect(JSON.parse(line.message)).toEqual({ rows: 60, stations: 2, newStations: 2 });
    expect(line.rows_new).toBe(60);
  });

  it('a defects file is checked against line data checked with it but not written yet', async () => {
    const db = fakeDb();
    const line = await importFile(db, 'line', fixture.production(), { checkOnly: true, runDetection: false });
    const defects = await importFile(db, 'defects', fixture.defects(), { checkOnly: true, batchId: line.id });
    expect(defects.status).toBe('CHECKED');
    expect(defects.errors).toEqual([]);
  });

  it('confirming writes the line data, then the defects file, in one batch', async () => {
    const db = fakeDb();
    const done = [];
    const hooks = { onDone: async (imp) => { done.push(imp.kind); } };
    const line = await importFile(db, 'line', fixture.production(), { checkOnly: true, runDetection: false });
    const defects = await importFile(db, 'defects', fixture.defects(), { checkOnly: true, batchId: line.id });
    for (const imp of [line, defects]) {
      const r = await confirmImport({ importId: imp.id }, db);
      expect(r.event).toEqual({ type: 'importFinish', importId: imp.id });
      await importFinishJob(r.event, db, TODAY, hooks);
    }
    expect(db.t.imports.get(line.id).status).toBe('DONE');
    expect(db.t.imports.get(defects.id).status).toBe('DONE');
    expect(db.t.production.size).toBe(60);
    expect([...db.t.defects.values()].every((d) => d.batchId === line.id)).toBe(true);
    expect(done).toEqual(['line', 'defects']);
  });

  it('a file with problems is rejected at the check, so it cannot be confirmed', async () => {
    const db = fakeDb();
    const bad = await importFile(db, 'line', 'station_code,week_start,shift,parts,defects\nL1_S1,2026-11-30,A,10,20\n', { checkOnly: true });
    expect(bad.status).toBe('REJECTED');
    expect((await confirmImport({ importId: bad.id }, db)).error).toMatch(/rejected/);
  });

  it('"Choose a corrected file" cancels a checked import and drops its staged chunks', async () => {
    const db = fakeDb();
    const line = await importFile(db, 'line', fixture.production(), { checkOnly: true });
    expect(await cancelImport({ importId: line.id }, db)).toEqual({ cancelled: true });
    expect(db.t.imports.get(line.id).status).toBe('CANCELLED');
    expect(db.t.chunks.size).toBe(0);
    expect((await confirmImport({ importId: line.id }, db)).error).toMatch(/cancelled/);
  });
});

describe('what an import found', () => {
  it('detection after an import records one phrase for Past imports', async () => {
    const db = withDetection(fakeDb());
    const line = await importFile(db, 'line', fixture.production(), { runDetection: false });
    const defects = await importFile(db, 'defects', fixture.defects(), { batchId: line.id });
    await detectJob({ reason: 'import', importId: defects.id }, {
      db, jira: fakeCapaJira(), loadConfig: async () => ({ projectKey: 'CAPA', issueTypeId: '1', minExpected: 5, baselineWeeks: 8 }),
      saveRun: async () => {}, now: () => `${TODAY}T00:00:00Z`, asOf: async () => TODAY,
    });
    expect(db.t.imports.get(defects.id).found).toBe('1 new problem, 2 to watch');
  });

  it('words the phrase', () => {
    const s = (created, attached, watch, errors = []) => ({ created: Array(created).fill({}), attached: Array(attached).fill({}), watch: Array(watch).fill({}), errors });
    expect(foundText(s(0, 0, 0))).toBe('Nothing unusual');
    expect(foundText(s(2, 1, 0))).toBe('2 new problems, a known problem again');
  });
});
