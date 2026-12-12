// "Undo import" from start to finish, offline: real import, detection, fixture and undo jobs on the
// in-memory database and Jira.

import { describe, expect, it } from 'vitest';
import { detectJob } from '../src/jobs/detect.js';
import { undoImportJob } from '../src/jobs/undoImport.js';
import { loadM7FixtureJob } from '../src/jobs/loadM7Fixture.js';
import {
  fakeCapaJira, fakeDb, importFile, TODAY, withDetection, withUndo, withVerification,
} from './helpers/importHarness.js';
import { fixture, SECOND_WEEK } from '../scripts/make-m4-fixture.mjs';

const CFG = { projectKey: 'CAPA', issueTypeId: '10050', minExpected: 5, baselineWeeks: 8 };
const INLINE = new Set(['paragraph', 'heading']);
const adfText = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(adfText).join(INLINE.has(node.type) ? '' : ' '));

function site() {
  const db = withUndo(withVerification(withDetection(fakeDb())));
  const jira = fakeCapaJira();
  const detect = () => detectJob({ reason: 'test' }, {
    db, jira, loadConfig: async () => CFG, saveRun: async () => {}, now: () => `${TODAY}T00:00:00Z`, asOf: async () => TODAY,
  });
  const undo = (batchId) => undoImportJob({ batchId }, {
    db, jira, loadConfig: async () => CFG, saveRun: async () => {}, today: () => TODAY, now: () => `${TODAY}T00:00:00Z`,
  });
  /** Line data with its defects file in one batch, as the Data tab sends them. */
  const importPair = async (production, defects) => {
    const a = await importFile(db, 'line', production, { runDetection: false });
    const b = await importFile(db, 'defects', defects, { batchId: a.id });
    expect([a.status, b.status]).toEqual(['DONE', 'DONE']);
    expect(b.batch_id).toBe(a.id);
    return a.id;
  };
  const comments = (key) => jira.comments.filter((c) => c.key === key).map((c) => adfText(c.body));
  return { db, jira, detect, undo, importPair, comments };
}

describe('import batches', () => {
  it('tags every row with its batch; a defects file joins its line import', async () => {
    const s = site();
    const batch = await s.importPair(fixture.production(), fixture.defects());
    expect([...s.db.t.production.values()].every((r) => r.batchId === batch)).toBe(true);
    expect([...s.db.t.defects.values()].every((r) => r.batchId === batch)).toBe(true);
  });

  it('claims rows stored before batches existed when the same file is imported again', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    for (const m of [s.db.t.production, s.db.t.defects]) for (const r of m.values()) r.batchId = null;
    const batch = await s.importPair(fixture.production(), fixture.defects());
    expect([...s.db.t.production.values()].every((r) => r.batchId === batch)).toBe(true);
    expect([...s.db.t.defects.values()].every((r) => r.batchId === batch)).toBe(true);
  });
});

describe('undo import', () => {
  it('undoing the M4 data removes its rows, dismisses its signals and closes its CAPA in Jira', async () => {
    const s = site();
    const batch = await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    expect(s.db.t.capas.map((c) => c.issueKey)).toEqual(['CAPA-1']);

    const r = await s.undo(batch);
    expect(r.status).toBe('DONE');
    expect(r.closed).toEqual(['CAPA-1']);
    expect(s.db.t.production.size + s.db.t.defects.size).toBe(0);
    expect(s.db.t.capas[0]).toMatchObject({ stage: 'UNDONE', outcome: 'UNDONE', closedOn: TODAY });
    // Closed, never deleted.
    expect(s.jira.issues.get('CAPA-1')).toMatchObject({ category: 'done' });
    expect(s.jira.issues.get('CAPA-1').property.stage).toBe('UNDONE');
    expect(s.comments('CAPA-1').at(-1)).toMatch(/^Import undone: line\.csv, defects\.csv was removed from ClosedLoop\. Without that data the spike/);
    // Stations and lines left empty are removed (with their signals); the imports say UNDONE.
    expect(s.db.t.stations).toEqual([]);
    expect(s.db.t.lines).toEqual([]);
    expect([...s.db.t.imports.values()].every((i) => i.status === 'UNDONE')).toBe(true);
  });

  it('undoing only the second spike week dismisses its signals and keeps the CAPA open', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    const week2 = await s.importPair(fixture.week2Production(), fixture.week2Defects());
    await s.detect();
    const attached = [...s.db.t.signals.values()].filter((x) => x.weekStart === SECOND_WEEK);
    expect(attached.every((x) => x.status === 'ATTACHED')).toBe(true);

    const r = await s.undo(week2);
    expect(r.closed).toEqual([]);
    expect(r.commented).toEqual(['CAPA-1']);
    expect([...s.db.t.signals.values()].filter((x) => x.weekStart === SECOND_WEEK).every((x) => x.status === 'DISMISSED')).toBe(true);
    expect([...s.db.t.signals.values()].filter((x) => x.weekStart !== SECOND_WEEK).every((x) => x.status !== 'DISMISSED')).toBe(true);
    expect(s.db.t.capas[0].stage).toBe('INVESTIGATE');
    expect(s.comments('CAPA-1').at(-1)).toContain(`week(s) of ${SECOND_WEEK} no longer hold and were dismissed`);
    // The station keeps its data, and its scanned week moves back so a re-import is evaluated again.
    const st = s.db.t.stations.find((x) => x.code === 'L2_S32');
    expect(st.scannedThrough < SECOND_WEEK).toBe(true);
    // Importing week 2 again attaches it again.
    await s.importPair(fixture.week2Production(), fixture.week2Defects());
    const again = await s.detect();
    expect(again.attached.map((a) => a.key)).toEqual(['CAPA-1']);
  });

  it('undoing the M7 fixture removes everything it loaded and closes both CAPAs', async () => {
    const s = site();
    const run = await loadM7FixtureJob({}, {
      importDb: s.db, detectionDb: s.db, jira: s.jira, insertApprovedSopChange: s.db.insertApprovedSopChange,
      loadConfig: async () => CFG, save: async () => {}, verify: async () => {}, today: () => TODAY,
    });
    const r = await s.undo(run.batchId);
    expect(r.closed.sort()).toEqual(['CAPA-1', 'CAPA-2']);
    for (const m of [s.db.t.production, s.db.t.defects, s.db.t.roster, s.db.t.training]) expect(m.size).toBe(0);
    expect(s.db.t.sopChanges).toEqual([]);
    expect(s.db.t.stations).toEqual([]);
    expect(s.db.t.capas.every((c) => c.stage === 'UNDONE')).toBe(true);
    expect(s.comments('CAPA-2').at(-1)).toContain('created with that import');
  });

  it('a Jira error leaves the batch undoable, and the second undo finishes the job', async () => {
    const s = site();
    const batch = await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    const real = s.jira.transitionToCategory;
    s.jira.transitionToCategory = async () => { throw new Error('Jira down (test)'); };
    const first = await s.undo(batch);
    expect(first.status).toBe('ERRORS');
    expect([...s.db.t.imports.values()].every((i) => i.status === 'DONE')).toBe(true);
    s.jira.transitionToCategory = real;
    const second = await s.undo(batch);
    expect(second.status).toBe('DONE');
    expect(second.closed).toEqual(['CAPA-1']);
  });
});
