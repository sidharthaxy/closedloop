// Detection from start to finish, offline: the M4 fixture goes through the real import code (the same
// chunks, checks and writes as on the site), then the real detection job runs on what was stored,
// against an in-memory Jira.

import { describe, expect, it } from 'vitest';
import { detectJob } from '../src/jobs/detect.js';
import { fakeCapaJira, fakeDb, importFile, withDetection } from './helpers/importHarness.js';
import { fixture, SECOND_WEEK, SPIKE_WEEK } from '../scripts/make-m4-fixture.mjs';
import { defectsCsv, lineDataCsv } from '../scripts/make-sample-csv.mjs';

const CFG = { projectKey: 'CAPA', issueTypeId: '10050', minExpected: 5, baselineWeeks: 8 };

/** All text in an ADF document, joined. */
const adfText = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(adfText).join(' '));

function site({ cfg = CFG } = {}) {
  const db = withDetection(fakeDb());
  const jira = fakeCapaJira();
  const queued = [];
  const runs = [];
  const hooks = { onDone: async (imp) => { if (['line', 'defects'].includes(imp.kind) && Number(imp.run_detection) === 1) queued.push(imp.id); } };
  const deps = { db, jira, loadConfig: async () => cfg, saveRun: async (r) => { runs.push(r); }, now: () => '2026-12-12T00:00:00Z' };
  const detect = (opts = {}) => detectJob({ reason: 'test', ...opts }, deps);
  /** Line data with its defects file, as the Data tab sends them: detection after the defects only. */
  const importPair = async (production, defects) => {
    const a = await importFile(db, 'line', production, { runDetection: false, hooks });
    const b = await importFile(db, 'defects', defects, { hooks });
    expect([a.status, b.status]).toEqual(['DONE', 'DONE']);
  };
  return { db, jira, queued, runs, deps, detect, importPair, hooks };
}

const stationId = (db, code) => db.t.stations.find((s) => s.code === code).id;
const signals = (db) => [...db.t.signals.values()];

describe('M4 fixture: L2_S32 shift B spike on TORQUE_LOW, L2_S40 low volume', () => {
  it('queues detection after the defects file, not after the line data sent with it', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    expect(s.queued).toHaveLength(1);
    const imp = s.db.t.imports.get(s.queued[0]);
    expect(imp.kind).toBe('defects');
  });

  it('opens exactly one CAPA for L2_S32 with the right numbers, and only a WATCH for L2_S40', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    const run = await s.detect();

    expect(run.status).toBe('DONE');
    expect(s.jira.issues.size).toBe(1);
    const [issue] = [...s.jira.issues.values()];
    expect(issue.key).toBe('CAPA-1');
    expect(issue.issueTypeId).toBe('10050');
    expect(issue.summary).toBe('Line 2 · Station 32, shift B: Torque low at 2.5 per 100 parts (normal 0.51)');

    // Guide 6.2 property shape, with the defect code.
    expect(issue.property).toMatchObject({
      stage: 'INVESTIGATE',
      stationId: stationId(s.db, 'L2_S32'),
      stationCode: 'L2_S32',
      shift: 'B',
      defectCode: 'TORQUE_LOW',
      rootCause: { category: null, systemicCause: null, proposedBy: null, pickedBy: null },
      reopenCount: 0,
      effectiveDate: null,
      sopPageId: null,
      sopVersionAtE: null,
      demo: false,
    });
    expect(issue.property.detection.rules).toEqual(['WE1_3SIGMA']);

    // Baseline: 8 weeks before the spike (2026-10-05 .. 2026-11-23), 8 x 1,950 parts, 80 TORQUE_LOW.
    expect(s.db.t.capas).toHaveLength(1);
    expect(s.db.t.capas[0]).toMatchObject({
      issueKey: 'CAPA-1', defectCode: 'TORQUE_LOW', shift: 'B', stage: 'INVESTIGATE',
      baselineStart: '2026-10-05', baselineEnd: '2026-11-23', n0: 15600, x0: 80,
      spikeStart: SPIKE_WEEK, spikeEnd: SPIKE_WEEK, spikeN: 1950, spikeX: 48,
    });
    expect(s.db.t.capas[0].ps).toBeCloseTo(48 / 1950, 12);

    const text = adfText(issue.description);
    for (const t of ['Line 2 · Station 32', 'TORQUE_LOW', 'Torque low', '15,600', '1,950', '0.51 per 100 parts', '2.5 per 100 parts', '10.0 defects were expected', 'one week above the 3σ limit', 'All defects']) {
      expect(text).toContain(t);
    }

    // Signals: the TORQUE_LOW series opened the CAPA; the total rate of the same week is attached.
    const s32 = signals(s.db).filter((x) => x.details.stationCode === 'L2_S32');
    expect(s32.map((x) => [x.seriesCode, x.status, x.capaKey]).sort()).toEqual([['*', 'ATTACHED', 'CAPA-1'], ['TORQUE_LOW', 'CAPA', 'CAPA-1']]);

    // L2_S40: 7 of 120 parts is beyond 3σ, but only 1 defect was expected: WATCH, no CAPA.
    const s40 = signals(s.db).filter((x) => x.details.stationCode === 'L2_S40');
    expect(s40.length).toBeGreaterThan(0);
    expect(s40.every((x) => x.status === 'WATCH' && x.capaKey === null && x.defectCode === 'QC_FAIL')).toBe(true);
    expect(s40[0].details.expectedDefects).toBeCloseTo(1, 6);
    expect(s.db.t.capas.some((c) => c.stationId === stationId(s.db, 'L2_S40'))).toBe(false);
    expect(run.watch.map((w) => w.station)).toContain('L2_S40');
  });

  it('running detection again creates nothing', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    const nSignals = s.db.t.signals.size;
    const run = await s.detect();
    expect(run.created).toEqual([]);
    expect(run.attached).toEqual([]);
    expect(s.jira.issues.size).toBe(1);
    expect(s.jira.comments).toHaveLength(0);
    expect(s.db.t.signals.size).toBe(nSignals);
  });

  it('re-importing the same files and detecting again creates nothing', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    expect(s.jira.issues.size).toBe(1);
    expect(s.jira.comments).toHaveLength(0);
  });

  it('a second spike week on the same station and code is attached to the open CAPA', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    await s.importPair(fixture.week2Production(), fixture.week2Defects());
    const run = await s.detect();

    expect(run.created).toEqual([]);
    expect(s.jira.issues.size).toBe(1);
    expect(run.attached).toEqual([{ key: 'CAPA-1', signals: 2, weeks: [SECOND_WEEK] }]);
    expect(s.jira.comments).toHaveLength(1);
    const comment = adfText(s.jira.comments[0].body);
    expect(comment).toContain(`week of ${SECOND_WEEK}`);
    expect(comment).toContain('46 of 1,950 parts');
    expect(comment).toContain('94 TORQUE_LOW defects in 3,900 parts');

    expect(s.db.t.capas[0]).toMatchObject({ spikeStart: SPIKE_WEEK, spikeEnd: SECOND_WEEK, spikeN: 3900, spikeX: 94, n0: 15600, x0: 80 });
    const week2 = signals(s.db).filter((x) => x.weekStart === SECOND_WEEK);
    expect(week2.map((x) => [x.seriesCode, x.status, x.capaKey]).sort()).toEqual([['*', 'ATTACHED', 'CAPA-1'], ['TORQUE_LOW', 'ATTACHED', 'CAPA-1']]);
    // The second week is still measured against the baseline from before the spike started.
    expect(week2.find((x) => x.seriesCode === 'TORQUE_LOW').baselineRate).toBeCloseTo(80 / 15600, 12);
  });

  it('opens a new CAPA if the open one was deleted in Jira', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    s.jira.issues.delete('CAPA-1');
    await s.importPair(fixture.week2Production(), fixture.week2Defects());
    const run = await s.detect();
    expect(run.created.map((c) => c.key)).toEqual(['CAPA-2']);
    expect(s.db.t.capas.find((c) => c.issueKey === 'CAPA-1').stage).toBe('DELETED');
  });
});

describe('detection without setup, and after a run that stopped half way', () => {
  it('waits for Setup without evaluating any week', async () => {
    const s = site({ cfg: { ...CFG, projectKey: null, issueTypeId: null } });
    await s.importPair(fixture.production(), fixture.defects());
    const run = await s.detect();
    expect(run.status).toBe('NEEDS_SETUP');
    expect(s.db.t.signals.size).toBe(0);
    expect(s.db.t.stations.every((x) => !x.scannedThrough)).toBe(true);
    s.deps.loadConfig = async () => CFG;
    await s.detect();
    expect(s.jira.issues.size).toBe(1);
  });

  it('records the CAPA of an issue created just before a failure, without a second issue', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    s.db.fail.insertCapa = 1;
    await expect(s.detect()).rejects.toThrow(/detection: L2_S32: Something went wrong while checking L2_S32/);
    expect(s.jira.issues.size).toBe(1);
    expect(s.db.t.capas).toHaveLength(0);
    const run = await s.detect({ retryCount: 1 });
    expect(run.recovered).toEqual(['CAPA-1']);
    expect(s.jira.issues.size).toBe(1);
    expect(s.db.t.capas.map((c) => c.issueKey)).toEqual(['CAPA-1']);
    expect(signals(s.db).filter((x) => x.capaKey === 'CAPA-1').map((x) => x.status).sort()).toEqual(['ATTACHED', 'CAPA']);
  });

  it('opens the CAPA on the next run if Jira refused the issue', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    s.jira.failCreate = 1;
    await expect(s.detect()).rejects.toThrow(/detection: L2_S32: Something went wrong while checking L2_S32/);
    expect(s.jira.issues.size).toBe(0);
    const run = await s.detect({ retryCount: 1 });
    expect(run.created.map((c) => c.station)).toEqual(['L2_S32']);
    expect(s.jira.issues.size).toBe(1);
    expect(signals(s.db).some((x) => x.status === 'OPENING')).toBe(false);
  });

  it('stops retrying after the last attempt and says the station will be evaluated again', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    s.jira.failCreate = 1;
    const run = await s.detect({ retryCount: 2 });
    expect(run.status).toBe('ERRORS');
    expect(run.message).toMatch(/evaluated again/);
  });
});

describe('the M2 sample data (100 weeks of steady noise on L5/L6)', () => {
  it('opens no CAPA: a first scan evaluates only each station\'s latest week', async () => {
    const s = site();
    await s.importPair(lineDataCsv(), defectsCsv());
    const run = await s.detect();
    expect(run.stations).toBe(25);
    expect(run.weeksEvaluated).toBe(25);
    expect(s.jira.issues.size).toBe(0);
  });
});

describe('Past imports always show a final result', () => {
  it('a run started without an import id marks earlier imports that wait for one as checked', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    const defectsImport = [...s.db.t.imports.values()].find((i) => i.kind === 'defects');
    expect(defectsImport.found).toBeNull();
    await s.detect(); // e.g. "Run detection" or the daily trigger
    expect(defectsImport.found).toBe('Checked');
    // The import's own run, if it comes after, replaces it with its result.
    await s.detect({ importId: defectsImport.id });
    expect(defectsImport.found).toBe('Nothing unusual');
  });

  it('before Setup, the import says so instead of waiting', async () => {
    const s = site({ cfg: { ...CFG, projectKey: null } });
    await s.importPair(fixture.production(), fixture.defects());
    const defectsImport = [...s.db.t.imports.values()].find((i) => i.kind === 'defects');
    await s.detect({ importId: defectsImport.id });
    expect(defectsImport.found).toBe('Not checked yet: run Setup first');
  });
});

describe('corrected past weeks', () => {
  /** The fixture's defects rows of one station-week-shift, with one code's count changed. */
  const correction = (week, shift, code, delta) => {
    const [header, ...rows] = fixture.defects().trim().split('\n');
    const mine = rows.filter((l) => l.startsWith(`L2_S32,${week},${shift},`))
      .map((l) => {
        const p = l.split(',');
        return p[3] === code ? [...p.slice(0, 4), Number(p[4]) + delta].join(',') : l;
      });
    expect(mine.length).toBeGreaterThan(0);
    return `${header}\n${mine.join('\n')}\n`;
  };
  const closeCapa1 = (s) => {
    const c = s.db.t.capas.find((x) => x.issueKey === 'CAPA-1');
    Object.assign(c, { stage: 'CLOSED', closedOn: '2026-12-01', outcome: 'FIXED' });
    return c;
  };

  it('checks the corrected week again and notes it on the closed CAPA, which stays closed', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    const capa = closeCapa1(s);
    const before = s.db.t.stations.find((x) => x.code === 'L2_S32').scannedThrough;

    const fix = await importFile(s.db, 'defects', correction(capa.baselineStart, 'B', 'TORQUE_LOW', -1), { hooks: s.hooks });
    expect(fix.status).toBe('DONE');
    expect(JSON.parse(fix.corrected_json)).toEqual([{ station: 'L2_S32', week: capa.baselineStart, codes: ['TORQUE_LOW'] }]);

    const rewound = [];
    const rewind = s.db.rewindScannedThrough;
    s.db.rewindScannedThrough = async (id, week) => { rewound.push(week); return rewind(id, week); };
    const run = await s.detect({ importId: fix.id });

    expect(rewound).toEqual([new Date(Date.parse(`${capa.baselineStart}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10)]);
    expect(run.rechecked).toEqual(['L2_S32']);
    expect(s.db.t.stations.find((x) => x.code === 'L2_S32').scannedThrough).toBe(before); // checked up to date again
    expect(run.created).toEqual([]); // the closed CAPA's own signals are known: nothing new opens
    expect(run.correctedClosed).toEqual(['CAPA-1']);
    const note = s.jira.comments.filter((c) => c.key === 'CAPA-1').map((c) => adfText(c.body)).find((t) => /Past data corrected/.test(t));
    expect(note).toMatch(new RegExp(`Line 2 · Station 32 for the week of ${capa.baselineStart}`));
    expect(note).toMatch(/did not reopen it or change its verdict/);
    expect(s.db.t.capas.find((x) => x.issueKey === 'CAPA-1')).toMatchObject({ stage: 'CLOSED', outcome: 'FIXED', closedOn: '2026-12-01' });
  });

  it('a corrected week of another defect code, or an unchanged re-import, leaves closed CAPAs alone', async () => {
    const s = site();
    await s.importPair(fixture.production(), fixture.defects());
    await s.detect();
    const capa = closeCapa1(s);
    const other = await importFile(s.db, 'defects', correction(capa.baselineStart, 'B', 'MISSING_CLIP', -1), { hooks: s.hooks });
    const run = await s.detect({ importId: other.id });
    expect(run.rechecked).toEqual(['L2_S32']);
    expect(run.correctedClosed).toEqual([]);
    expect(s.jira.comments.some((c) => /Past data corrected/.test(adfText(c.body)))).toBe(false);

    const same = await importFile(s.db, 'defects', correction(capa.baselineStart, 'B', 'MISSING_CLIP', -1), { hooks: s.hooks });
    expect(same.corrected_json ?? null).toBeNull(); // nothing changed: no correction recorded
  });
});
