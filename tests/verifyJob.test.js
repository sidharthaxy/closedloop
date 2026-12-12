// Verification from start to finish, offline: the M7 fixture is loaded by the real fixture job,
// then runVerification + verifyBatchJob run at the dates the time slider would set, against an
// in-memory database and Jira.

import { describe, expect, it } from 'vitest';
import { runVerification, verifyBatchJob } from '../src/jobs/verify.js';
import { loadM7FixtureJob } from '../src/jobs/loadM7Fixture.js';
import { addDays } from '../src/engine/verification.js';
import { fakeCapaJira, fakeDb, TODAY, withDetection, withVerification } from './helpers/importHarness.js';

const CFG = { projectKey: 'CAPA', issueTypeId: '10050', minExpected: 5, baselineWeeks: 8 };
// Inline text joined as written; blocks (paragraphs, cells, headings) separated by a space.
const INLINE = new Set(['paragraph', 'heading']);
const adfText = (node) => (node.type === 'text' ? node.text : (node.content ?? []).map(adfText).join(INLINE.has(node.type) ? '' : ' '));

async function site({ today = TODAY } = {}) {
  const db = withVerification(withDetection(fakeDb()));
  const jira = fakeCapaJira();
  const fixtureRuns = [];
  await loadM7FixtureJob({}, {
    importDb: db, detectionDb: db, jira, insertApprovedSopChange: db.insertApprovedSopChange, loadConfig: async () => CFG,
    save: async (r) => { fixtureRuns.push(r); }, verify: async () => {}, today: () => today,
  });
  let stored = null;
  const queue = [];
  const deps = {
    db, jira, getSetting: async () => null,
    saveRun: async (r) => { stored = JSON.parse(JSON.stringify(r)); },
    loadRun: async () => (stored ? JSON.parse(JSON.stringify(stored)) : null),
    enqueue: async (type, body) => { queue.push({ type, body }); },
    today: () => today, now: () => `${today}T06:00:00Z`,
  };
  /** What the slider (or the daily trigger) does: runVerification, then the queued batches. */
  const verifyAt = async (asOf) => {
    await runVerification(asOf, { reason: 'test' }, deps);
    while (queue.length) {
      const { type, body } = queue.shift();
      expect(type).toBe('verifyBatch');
      await verifyBatchJob(body, deps);
    }
    return stored;
  };
  const capa = (code) => db.t.capas.find((c) => c.stationCode === code);
  const comments = (key) => jira.comments.filter((c) => c.key === key).map((c) => adfText(c.body));
  const verdicts = (key) => [...db.t.verdicts.values()].filter((v) => v.capaKey === key).sort((a, b) => a.checkpoint - b.checkpoint);
  return { db, jira, deps, verifyAt, capa, comments, verdicts, fixtureRuns, today, queue };
}

describe('M7 fixture loaded by the fixture job', () => {
  it('creates two CAPAs as the app, one closed earlier as operator error, all tagged with one batch', async () => {
    const s = await site();
    expect(s.fixtureRuns.at(-1).status).toBe('DONE');
    expect(s.jira.issues.size).toBe(2);
    const s1 = s.capa('L9_S1');
    const s2 = s.capa('L9_S2');
    expect(s1).toMatchObject({ stage: 'INVESTIGATE', defectCode: 'TORQUE_LOW', n0: 16000, x0: 80 });
    expect(s2).toMatchObject({ stage: 'CLOSED_MANUAL', rootCauseCategory: 'OPERATOR_ERROR', outcome: 'CLOSED_MANUAL' });
    expect(s.jira.issues.get(s2.issueKey).category).toBe('done');
    const batch = s1.batchId;
    expect(s2.batchId).toBe(batch);
    for (const m of [s.db.t.production, s.db.t.defects, s.db.t.roster, s.db.t.training]) {
      expect([...m.values()].every((r) => r.batchId === batch)).toBe(true);
    }
    expect(s.db.t.sopChanges.every((c) => c.batchId === batch)).toBe(true);
    // No operator names anywhere: ids only.
    expect([...s.db.t.roster.values()].every((r) => /^OP-\d+$/.test(r.operator))).toBe(true);
  });

  it('refuses to load twice', async () => {
    const s = await site();
    const again = await loadM7FixtureJob({}, {
      importDb: s.db, detectionDb: s.db, jira: s.jira, insertApprovedSopChange: s.db.insertApprovedSopChange,
      loadConfig: async () => CFG, save: async () => {}, verify: async () => {}, today: () => TODAY,
    });
    expect(again.status).toBe('EXISTS');
    expect(s.jira.issues.size).toBe(2);
  });
});

describe('time slider: day 0, 30, 60, 90', () => {
  it('day 0: the clock starts for both CAPAs, no verdict yet', async () => {
    const s = await site();
    const run = await s.verifyAt(TODAY);
    expect(run).toMatchObject({ status: 'DONE', capas: 2, simulated: false, message: 'No checkpoint was due.' });
    expect(s.capa('L9_S1')).toMatchObject({ effectiveDate: TODAY, stage: 'VERIFY', eReason: null, sopVersionAtE: 5 });
    expect(s.capa('L9_S2')).toMatchObject({ effectiveDate: TODAY, stage: 'CLOSED_MANUAL', sopVersionAtE: 3 });
    const [started] = s.comments(s.capa('L9_S1').issueKey).filter((c) => c.includes('clock started'));
    expect(started).toContain(`effective date ${TODAY}`);
    expect(started).toContain('9 of 10 active operators');
    expect(started).toContain(`day 30 (${addDays(TODAY, 30)})`);
  });

  it('gives the expected verdict at each checkpoint, closes the FIXED one and reopens the NOT_FIXED one', async () => {
    const s = await site();
    await s.verifyAt(TODAY);
    const k1 = s.capa('L9_S1').issueKey;
    const k2 = s.capa('L9_S2').issueKey;

    // Day 30.
    const d30 = addDays(TODAY, 30);
    let run = await s.verifyAt(d30);
    expect(run.simulated).toBe(true);
    expect(s.verdicts(k1).map((v) => v.verdict)).toEqual(['HOLDING']);
    expect(s.verdicts(k2).map((v) => v.verdict)).toEqual(['INCONCLUSIVE']);
    // Only the weeks up to day 30 are read: 5 Mondays from the first post-fix week.
    expect(s.verdicts(k1)[0]).toMatchObject({ n1: 10000, x1: 35, asOf: d30, simulated: true });
    const c30 = s.comments(k1).at(-1);
    expect(c30).toContain('Day 30 check: Holding');
    expect(c30).toContain('10,000');
    expect(c30).toContain(`Next check: day 60 on ${addDays(TODAY, 60)}`);
    expect(c30).toContain(`Simulated date ${d30}`);
    expect(s.capa('L9_S1').stage).toBe('VERIFY');
    expect(s.capa('L9_S2').stage).toBe('CLOSED_MANUAL');

    // Day 60: L9_S2 comes back.
    run = await s.verifyAt(addDays(TODAY, 60));
    expect(s.verdicts(k1).map((v) => v.verdict)).toEqual(['HOLDING', 'HOLDING']);
    expect(s.verdicts(k2).map((v) => v.verdict)).toEqual(['INCONCLUSIVE', 'NOT_FIXED']);
    expect(s.capa('L9_S2')).toMatchObject({ stage: 'INVESTIGATE', reopenCount: 1, effectiveDate: null, lastReopenOn: addDays(TODAY, 60) });
    expect(s.jira.issues.get(k2).category).toBe('indeterminate');
    expect(s.jira.issues.get(k2).property).toMatchObject({ stage: 'INVESTIGATE', reopenCount: 1 });
    const reopen = s.comments(k2).at(-1);
    expect(reopen).toContain('Day 60 check: Not fixed');
    expect(reopen).toContain('Parts made (n1)');
    expect(reopen).toContain('18,000');
    expect(reopen).toMatch(/p-value, one-sided exact binomial \(p1 > p0\) 0\.00\d\d/);
    expect(reopen).toContain('Alpha used 0.01');
    expect(reopen).toContain('Back to Investigate (reopen 1)');

    // Day 90: L9_S1 is fixed and closes; L9_S2 waits for a new SOP change.
    run = await s.verifyAt(addDays(TODAY, 90));
    expect(s.verdicts(k1).map((v) => v.verdict)).toEqual(['HOLDING', 'HOLDING', 'FIXED']);
    expect(s.capa('L9_S1')).toMatchObject({ stage: 'CLOSED', outcome: 'FIXED', closedOn: addDays(TODAY, 90) });
    expect(s.jira.issues.get(k1).category).toBe('done');
    expect(s.comments(k1).at(-1)).toContain('moves this CAPA to Done');
    expect(s.capa('L9_S2').eReason).toBe(`Reopened on ${addDays(TODAY, 60)} after a Not fixed verdict: waiting for a new approved SOP change.`);
    expect(s.verdicts(k2)).toHaveLength(2);
    expect(run.status).toBe('DONE');
  });

  it('jumping straight to day 90 evaluates 30, 60 and 90 in order, each on its own weeks', async () => {
    const s = await site();
    await s.verifyAt(addDays(TODAY, 90));
    const k1 = s.capa('L9_S1').issueKey;
    const v = s.verdicts(k1);
    expect(v.map((x) => [x.checkpoint, x.verdict])).toEqual([[30, 'HOLDING'], [60, 'HOLDING'], [90, 'FIXED']]);
    expect(v[0].n1).toBe(10000);
    expect(v[0].n1 < v[1].n1 && v[1].n1 < v[2].n1).toBe(true);
    expect(s.verdicts(s.capa('L9_S2').issueKey).map((x) => x.verdict)).toEqual(['INCONCLUSIVE', 'NOT_FIXED']);
  });

  it('a repeated run on the same date changes nothing', async () => {
    const s = await site();
    await s.verifyAt(addDays(TODAY, 60));
    const before = { comments: s.jira.comments.length, verdicts: s.db.t.verdicts.size, transitions: s.jira.transitions.length };
    const run = await s.verifyAt(addDays(TODAY, 60));
    expect(run.message).toBe('No checkpoint was due.');
    expect({ comments: s.jira.comments.length, verdicts: s.db.t.verdicts.size, transitions: s.jira.transitions.length }).toEqual(before);
  });

  it('a second reopen escalates to the quality manager', async () => {
    const s = await site();
    await s.verifyAt(addDays(TODAY, 60));
    const c = s.capa('L9_S2');
    // A new change is approved and published after the reopen, and the shift is trained on it.
    const pub = addDays(TODAY, 61);
    await s.db.insertApprovedSopChange({ id: 'x', capaKey: c.issueKey, sopCode: 'SOP-L9-S2', newVersion: 4, publishedOn: pub, batchId: c.batchId });
    await s.db.upsertTraining(Array.from({ length: 9 }, (_, i) => ({ operator: `OP-${9201 + i}`, sop: 'SOP-L9-S2', version: 4, completedOn: pub })), c.batchId);
    await s.verifyAt(addDays(pub, 30));
    expect(s.capa('L9_S2')).toMatchObject({ effectiveDate: pub, reopenCount: 2, stage: 'ESCALATED', escalated: true });
    expect(s.comments(c.issueKey).at(-1)).toContain('Second reopen: escalated to the quality manager');
  });
});

describe('effective date and data checks', () => {
  it('unknown training is not zero: E stays empty, the reason is stored and posted once', async () => {
    const s = await site();
    for (const [k, r] of s.db.t.training) if (r.sop === 'SOP-L9-S1' && r.version === 5 && r.operator >= 'OP-9108') s.db.t.training.delete(k);
    await s.verifyAt(TODAY);
    const c = s.capa('L9_S1');
    expect(c.effectiveDate).toBeNull();
    expect(c.eReason).toBe(`L9_S1 shift A: 7 of 10 active operators trained on SOP-L9-S1 v5 by ${TODAY}; 90% = 9 needed. Operators without a training record count as not trained.`);
    await s.verifyAt(addDays(TODAY, 30));
    expect(s.comments(c.issueKey).filter((x) => x.includes('clock not started'))).toHaveLength(1);
    expect(s.verdicts(c.issueKey)).toHaveLength(0);
  });

  it('falls back to all defects when a post-fix week has no breakdown, and says so', async () => {
    const s = await site();
    const c = s.capa('L9_S1');
    const station = c.stationId;
    const first = [...s.db.t.production.values()].filter((p) => p.stationId === station && p.week > TODAY).map((p) => p.week).sort()[0];
    for (const [k, d] of s.db.t.defects) if (d.stationId === station && d.week === first) s.db.t.defects.delete(k);
    await s.verifyAt(addDays(TODAY, 30));
    const [v] = s.verdicts(c.issueKey);
    expect(v.details.basis).toBe('total');
    expect(v.details.missingWeeks).toEqual([first]);
    expect(v.x1).toBe(35 + 5 * 4); // TORQUE_LOW + MISSING_CLIP in every post-fix week
    expect(s.comments(c.issueKey).at(-1)).toContain(`Breakdown by defect code missing for the week(s) of ${first}`);
  });

  it('warns "moved, not fixed" when the same defect rises at the next station', async () => {
    const s = await site();
    const s1 = s.capa('L9_S1');
    const s2 = s.db.t.stations.find((x) => x.code === 'L9_S2').id;
    // L9_S2's TORQUE_LOW (3 a week before) jumps to 15 a week after the fix at L9_S1.
    for (const d of s.db.t.defects.values()) if (d.stationId === s2 && d.defectCode === 'TORQUE_LOW' && d.week > TODAY) d.defects = 15;
    await s.verifyAt(addDays(TODAY, 30));
    const [v] = s.verdicts(s1.issueKey);
    expect(v.verdict).toBe('HOLDING');
    expect(v.details.moved.map((m) => m.label)).toEqual(['L9_S2 shift A']);
    expect(s.comments(s1.issueKey).at(-1)).toContain('Moved, not fixed? At L9_S2 shift A');
  });

  it('gives shared credit when another CAPA changed the same station inside the window', async () => {
    const s = await site();
    const s1 = s.capa('L9_S1');
    s.db.t.capas.push({ ...s1, issueKey: 'CAPA-99', defectCode: 'MISSING_CLIP', stage: 'CLOSED', effectiveDate: addDays(TODAY, 10) });
    await s.verifyAt(addDays(TODAY, 30));
    expect(s.verdicts(s1.issueKey)[0].details.joint).toEqual(['CAPA-99']);
    expect(s.comments(s1.issueKey).at(-1)).toContain('Shared credit: CAPA-99');
  });

  it('a batch of a replaced run is skipped', async () => {
    const s = await site();
    await runVerification(addDays(TODAY, 30), {}, s.deps);
    const stale = s.queue.shift();
    s.queue.length = 0;
    await runVerification(addDays(TODAY, 30), {}, s.deps);
    expect(await verifyBatchJob(stale.body, s.deps)).toBeNull();
    expect(s.db.t.verdicts.size).toBe(0);
  });
});
