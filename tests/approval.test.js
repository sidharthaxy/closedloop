// M6: approving, rejecting and training on a drafted SOP change. The approval service runs against
// an in-memory database, Confluence and Jira; the SOP page is the agent fixture's (SOP-L2-S35 v4).

import { userError } from '../src/lib/plainError.js';
import { describe, expect, it } from 'vitest';
import {
  approveSopChange, assignWaitingTasks, followUpApproval, markTrained, rejectSopChange, STALE_MESSAGE, supervisorKey,
} from '../src/capa/approval.js';
import { bilingualBrief, HINDI_SECTION_TITLE } from '../src/confluence/brief.js';
import { readSop, replaceStep, setSopVersion } from '../src/confluence/sopTable.js';
import { fixtureSopStorage } from '../src/demo/agentFixture.js';
import { effectiveDateFor } from '../src/engine/verification.js';
import { capaEvidence } from '../src/actions/views.js';
import { problemStage } from '../src/lib/present.js';

const TODAY = '2026-12-14';
const NEW_STEP = 'Run the nutrunner on both bolts, then check the controller shows 24 Nm and green for each bolt.';
const CAPA = {
  issueKey: 'CAPA-6', stationId: 's35', stationCode: 'L2_S35', shift: 'B', defectCode: 'TORQUE_LOW', stage: 'INVESTIGATE',
  n0: 16000, x0: 80, spikeStart: '2026-11-30', spikeEnd: '2026-12-07', spikeN: 4000, spikeX: 110, ps: 110 / 4000,
  baselineStart: '2026-10-05', baselineEnd: '2026-11-23', reopenCount: 0, lastReopenOn: null, effectiveDate: null, batchId: 'b1', demo: false,
};
const OPS_A = Array.from({ length: 10 }, (_, i) => `OP-35${String(i + 1).padStart(2, '0')}`);
const OPS_B = Array.from({ length: 7 }, (_, i) => `OP-35${21 + i}`);

function world({ pageVersion = 3, supervisors = { 'L2|B': { accountId: 'sup-b', displayName: 'Shift B Lead' } } } = {}) {
  const page = { id: '98305', title: 'SOP-L2-S35 Door hinge bolting', spaceId: '1', version: pageVersion, storage: fixtureSopStorage() };
  const change = {
    id: 'ch1', capaKey: 'CAPA-6', status: 'DRAFT', stepNo: 4, sopCode: 'SOP-L2-S35', pageId: '98305', baseVersion: 3,
    beforeText: 'Run the nutrunner on both bolts until it clicks.', afterText: NEW_STEP,
    reason: 'Shift B low torque 2.75 per 100 vs 0.50 normal; step 4 gives no torque value.', newVersion: null, publishedOn: null, followUp: null,
    batchId: 'b1', demo: false,
  };
  const training = [
    ...OPS_A.map((operatorId) => ({ operatorId, sopCode: 'SOP-L2-S35', version: 4, completedOn: '2026-06-01' })),
    ...OPS_B.slice(0, 4).map((operatorId) => ({ operatorId, sopCode: 'SOP-L2-S35', version: 4, completedOn: '2026-06-01' })),
  ];
  const db = {
    changes: [change], training, tasks: [], followUps: [],
    async getCapa(k) { return k === 'CAPA-6' ? { ...CAPA } : null; },
    async getSopChange(id) { const c = this.changes.find((x) => x.id === id); return c ? { ...c } : null; },
    async allSopChanges() { return this.changes.map((c) => ({ ...c })); },
    async moveStatus(id, from, to) { const c = this.changes.find((x) => x.id === id); if (c?.status !== from) return false; c.status = to; return true; },
    async markStale(id, by) { const c = this.changes.find((x) => x.id === id); c.status = 'STALE'; c.decidedBy = by; return true; },
    async markApproved(id, v) { Object.assign(this.changes.find((x) => x.id === id), { status: 'APPROVED', decidedBy: v.accountId, newVersion: v.newVersion, publishedOn: v.publishedOn, publishedVersion: v.publishedVersion }); return true; },
    async markRejected(id, v) { const c = this.changes.find((x) => x.id === id); if (c.status !== 'DRAFT') return false; Object.assign(c, { status: 'REJECTED', rejectReason: v.reason, decidedBy: v.accountId }); return true; },
    async saveFollowUp(id, f, briefId) { const c = this.changes.find((x) => x.id === id); c.followUp = f; c.briefPageId = briefId ?? c.briefPageId; this.followUps.push(f); },
    async activeRosterByShift() { return new Map([['A', OPS_A], ['B', OPS_B]]); },
    async trainingFor(code, asOf) { return this.training.filter((t) => t.sopCode === code && t.completedOn <= asOf); },
    async insertTrainingRows(capaKey, shift, key, ops, tag) { this.tasks.push({ capaKey, shift, key, ops, tag }); },
    async insertSopTraining(rows) { for (const r of rows) if (!this.training.some((t) => t.operatorId === r.operatorId && t.version === r.version)) this.training.push(r); },
    async markTasksDone() { return 0; },
  };
  const confluence = {
    page, updates: [], created: [],
    async readPage(id) { return id === page.id ? { ...page } : null; },
    async updatePage(u) { this.updates.push(u); if (u.version !== page.version + 1) { const e = new Error('conflict'); e.status = 409; throw e; } page.version = u.version; page.storage = u.storage; return { id: u.id, version: u.version }; },
    async findPageByTitle(_s, title) { const p = this.created.find((x) => x.title === title); return p ? { id: p.id, title } : null; },
    async createPage(p) { const made = { ...p, id: `brief-${this.created.length + 1}` }; this.created.push(made); return made; },
  };
  let n = 100;
  const jira = {
    issues: [], links: [], comments: [], moved: [],
    async myself() { return { accountId: 'acc-qe', displayName: 'Sam Rivera' }; },
    async createIssue(f) { n += 1; const issue = { key: `CAPA-${n}`, ...f }; this.issues.push(issue); return issue; },
    async linkIssues(a, b) { this.links.push([a, b]); return true; },
    async addComment(k, body) { this.comments.push({ k, body }); return true; },
    stuck: null, assigned: [],
    async transitionToCategory(k, cat, opts) { if (this.stuck) throw userError(this.stuck); this.moved.push([k, cat, opts?.onlyFrom ?? null]); return 'moved'; },
    async assignIssue(k, accountId) { this.assigned.push([k, accountId]); return true; },
    async mergeProperty() { return {}; },
  };
  const verified = [];
  const deps = {
    db, confluence, jira,
    when: async () => ({ asOf: TODAY }),
    space: async () => ({ spaceId: '1', spaceKey: 'QMS', briefsPageId: '777' }),
    config: async () => ({ projectKey: 'CAPA', trainingTypeId: '10050' }),
    getSetting: async (k) => (k === 'supervisors' ? JSON.stringify(supervisors) : null),
    verify: async (asOf) => { verified.push(asOf); },
  };
  return { db, confluence, jira, deps, verified, change };
}

const commentText = (c) => JSON.stringify(c.body);

describe('SOP page edits', () => {
  it('changes only the step\'s Instruction cell and the Version row', () => {
    const before = fixtureSopStorage();
    const step = replaceStep(before, 4, NEW_STEP);
    const out = setSopVersion(step.storage, 5);
    expect(out.found).toBe(true);
    const a = readSop(before);
    const b = readSop(out.storage);
    expect(b.details.version).toBe(5);
    expect(b.steps.find((s) => s.stepNo === 4)).toEqual({ ...a.steps.find((s) => s.stepNo === 4), instruction: NEW_STEP });
    expect(b.steps.filter((s) => s.stepNo !== 4)).toEqual(a.steps.filter((s) => s.stepNo !== 4));
    // Text like "$&" is not a replacement pattern, and markup is escaped.
    expect(readSop(replaceStep(before, 2, 'Torque <24 Nm> & check $& twice').storage).steps[1].instruction).toBe('Torque <24 Nm> & check $& twice');
    expect(readSop(replaceStep(before, 7, 'Scan the door barcode.').storage).steps.map((s) => s.stepNo)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(replaceStep(before, 9, 'x').error).toMatch(/steps 1 to 6/);
  });
});

describe('Approve and publish', () => {
  it('publishes the next page version with the approver\'s name, then the tasks and the English and Hindi brief', async () => {
    const w = world();
    const r = await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    expect(r).toMatchObject({ ok: true, approved: true, sop: { code: 'SOP-L2-S35', version: 5, pageVersion: 4 }, message: 'Published as SOP-L2-S35 v5.' });
    expect(w.confluence.updates).toHaveLength(1);
    expect(w.confluence.updates[0]).toMatchObject({ id: '98305', version: 4, message: 'ClosedLoop CAPA-6, approved by Sam Rivera' });
    expect(readSop(w.confluence.page.storage).steps[3].instruction).toBe(NEW_STEP);
    expect(w.db.changes[0]).toMatchObject({ status: 'APPROVED', decidedBy: 'acc-qe', newVersion: 5, publishedOn: TODAY, publishedVersion: 4 });

    // One task per shift (everyone must learn v5), the supervisor's for B, linked to the CAPA, ids only.
    expect(w.jira.issues.map((i) => [i.summary, i.assigneeId])).toEqual([
      ['Train shift A on SOP-L2-S35 v5 step 4 (CAPA-6)', null],
      ['Train shift B on SOP-L2-S35 v5 step 4 (CAPA-6)', 'sup-b'],
    ]);
    expect(JSON.stringify(w.jira.issues[1].description)).toContain(`Operator ids: ${OPS_B.join(', ')}.`);
    expect(w.jira.links).toEqual([['CAPA-101', 'CAPA-6'], ['CAPA-102', 'CAPA-6']]);
    expect(r.followUp.tasks[0]).toMatchObject({ noSupervisor: true, note: 'No supervisor for Shift A. Set one in Setup to assign this task.' });
    expect(r.followUp.tasks[1]).toMatchObject({ noSupervisor: false, assignee: 'Shift B Lead' });
    expect(w.db.tasks.map((t) => [t.shift, t.ops.length, t.tag.batchId])).toEqual([['A', 10, 'b1'], ['B', 7, 'b1']]);

    const brief = w.confluence.created[0];
    expect(brief).toMatchObject({ parentId: '777', title: 'Shift brief · CAPA-6 · SOP-L2-S35 v5 step 4' });
    expect(brief.draft).toBeFalsy();
    expect(brief.storage).toContain(`<ac:parameter ac:name="title">${HINDI_SECTION_TITLE}</ac:parameter>`);
    expect(brief.storage).toContain('2.75 bad parts per 100 parts made');
    expect(brief.storage).toContain('OP-3521 (B)');
    expect(r.followUp.brief).toEqual({ id: 'brief-1', title: brief.title });
    // To In Progress, and only ever from To Do (a later Retry never pulls a closed CAPA back).
    expect(w.jira.moved).toContainEqual(['CAPA-6', 'indeterminate', 'new']);
    expect(r.followUp).toMatchObject({ statusMoved: true, errors: [] });
    expect(commentText(w.jira.comments[0])).toContain('SOP-L2-S35 v5 published in Confluence');
    expect(problemStage(CAPA, w.db.changes)).toBe('FIXING');

    // Running the follow-up again (Retry, or the agent's create-training-tasks) creates nothing new.
    const again = await followUpApproval({ capaKey: 'CAPA-6', changeId: 'ch1' }, w.deps);
    expect(again.tasks.map((t) => t.key)).toEqual(['CAPA-101', 'CAPA-102']);
    expect(w.jira.issues).toHaveLength(2);
    expect(w.confluence.created).toHaveLength(1);
    // A second click on Approve is refused.
    expect(await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps)).toMatchObject({ ok: false, code: 'NOT_A_DRAFT' });
  });

  it('marks the draft stale when the SOP page changed since it was drafted, and publishes nothing', async () => {
    const w = world({ pageVersion: 4 });
    const r = await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    expect(r).toEqual({ ok: true, stale: true, message: STALE_MESSAGE, pageVersion: 4, baseVersion: 3 });
    expect(STALE_MESSAGE).toBe('The SOP changed since this was drafted. Ask the agent to redraft.');
    expect(w.confluence.updates).toHaveLength(0);
    expect(w.jira.issues).toHaveLength(0);
    expect(w.db.changes[0].status).toBe('STALE');
    expect(problemStage(CAPA, w.db.changes)).toBe('INVESTIGATING');
  });

  it('treats a save in Confluence between the read and the publish (409) as stale', async () => {
    const w = world();
    w.confluence.readPage = async () => ({ ...w.confluence.page });
    w.confluence.page.version = 3;
    const realUpdate = w.confluence.updatePage.bind(w.confluence);
    w.confluence.updatePage = async (u) => { w.confluence.page.version = 4; return realUpdate(u); };
    const r = await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    expect(r).toMatchObject({ ok: true, stale: true, message: STALE_MESSAGE });
    expect(w.db.changes[0].status).toBe('STALE');
  });
});

describe('Approve: what the panel shows when part of it fails', () => {
  it('says why the Jira status could not move to In Progress, and Retry moves it once the workflow allows it', async () => {
    const w = world();
    w.jira.stuck = 'the workflow has no move from "To Do" to an In Progress status that you can take (Jira offers: Done)';
    const r = await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    expect(r).toMatchObject({ ok: true, approved: true });
    expect(r.followUp.statusMoved).toBe(false);
    expect(r.followUp.errors).toEqual([`Jira status couldn't be moved to In Progress: ${w.jira.stuck}`]);
    expect(w.db.changes[0].followUp.errors).toHaveLength(1); // saved: the panel shows it with Retry
    expect(w.jira.issues).toHaveLength(2); // the rest of the follow-up still ran

    w.jira.stuck = null;
    // The agent's create-training-tasks runs the follow-up too, but never moves an issue.
    const byAgent = await followUpApproval({ capaKey: 'CAPA-6', changeId: 'ch1' }, w.deps);
    expect(byAgent).toMatchObject({ statusMoved: false });
    expect(byAgent.errors).toEqual(r.followUp.errors); // the reason stays on the panel
    expect(w.jira.moved).toEqual([]);
    // Retry on the panel (a person's click) does.
    const again = await followUpApproval({ capaKey: 'CAPA-6', changeId: 'ch1', moveStatus: true }, w.deps);
    expect(again).toMatchObject({ statusMoved: true, errors: [] });
    expect(w.jira.moved).toEqual([['CAPA-6', 'indeterminate', 'new']]);
    await followUpApproval({ capaKey: 'CAPA-6', changeId: 'ch1', moveStatus: true }, w.deps);
    expect(w.jira.moved).toHaveLength(1); // done once
  });

  it('assigns a shift\'s waiting training task once its supervisor is set on Setup', async () => {
    const w = world();
    await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    const out = await assignWaitingTasks({ key: 'L2|A', supervisor: { accountId: 'sup-a', displayName: 'Shift A Lead' } }, w.deps);
    expect(out).toEqual({ assigned: ['CAPA-101'], errors: [] });
    expect(w.jira.assigned).toEqual([['CAPA-101', 'sup-a']]);
    expect(w.db.changes[0].followUp.tasks[0]).toMatchObject({ key: 'CAPA-101', assignee: 'Shift A Lead', noSupervisor: false, note: null });
    expect(w.db.changes[0].followUp.tasks[1]).toMatchObject({ key: 'CAPA-102', assignee: 'Shift B Lead' }); // untouched
    expect((await assignWaitingTasks({ key: 'L2|A', supervisor: { accountId: 'sup-a' } }, w.deps)).assigned).toEqual([]);
  });
});

describe('The shift brief page', () => {
  it('shows English, the Hindi in a collapsed section, and one sign-off table with both languages', () => {
    const b = bilingualBrief({
      capaKey: 'CAPA-6', sopCode: 'SOP-L2-S35', version: 5, stepNo: 4, where: 'Line 2 · Station 35', shift: 'B',
      spike: '2.75', normal: '0.50', times: '5.5×', spikeWeeks: '49–50', before: 'Run until it clicks.', after: NEW_STEP, reason: 'Step 4 has no check.',
      coverage: [{ shift: 'B', activeOperators: 7, trained: 0 }], signOff: OPS_B.map((operatorId) => ({ shift: 'B', operatorId })),
    });
    const s = b.storage;
    const hindiAt = s.indexOf('<ac:structured-macro ac:name="expand">');
    expect(hindiAt).toBeGreaterThan(0);
    expect(s.indexOf('What changed')).toBeLessThan(hindiAt); // English first, open
    expect(s.slice(hindiAt)).toMatch(/^<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">हिन्दी \(Hindi\)<\/ac:parameter><ac:rich-text-body>.*क्या बदला/);
    expect(s.match(/<table>/g)).toHaveLength(5); // what changed + who, in each language, and one sign-off
    expect(s).toContain('<th><p>Operator ID / ऑपरेटर ID</p></th>');
    expect(s.match(/OP-3521 \(B\)/g)).toHaveLength(1);
    expect(s.lastIndexOf('Operator ID')).toBeGreaterThan(s.indexOf('</ac:structured-macro>')); // after the Hindi section
  });
});

describe('Reject with a reason', () => {
  it('needs a reason, returns the CAPA to Investigating, and the agent reads the reason', async () => {
    const w = world();
    expect(await rejectSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe', reason: 'no' }, w.deps)).toMatchObject({ ok: false, code: 'NO_REASON' });
    const reason = '24 Nm is the M8 spec; these hinges use M10 bolts at 45 Nm.';
    const r = await rejectSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe', reason }, w.deps);
    expect(r).toMatchObject({ ok: true, rejected: true });
    expect(w.db.changes[0]).toMatchObject({ status: 'REJECTED', rejectReason: reason, decidedBy: 'acc-qe' });
    expect(commentText(w.jira.comments[0])).toContain('rejected');
    expect(w.confluence.updates).toHaveLength(0);
    expect(problemStage(CAPA, w.db.changes)).toBe('INVESTIGATING');
    const ev = capaEvidence({
      capa: CAPA, sopChanges: w.db.changes, verdicts: [], proposals: [], sop: { code: 'SOP-L2-S35', version: 4 },
      trainingCoverage: [], spikeShifts: [], baselineShifts: [], pastCapas: [], asOf: TODAY,
    });
    expect(ev.stage.id).toBe('INVESTIGATING');
    expect(ev.sop.changes[0]).toMatchObject({ status: 'REJECTED', rejectReason: reason });
  });
});

describe('Mark trained', () => {
  it('writes training on the new version; at 90% of the CAPA\'s shift it starts verification, which sets the effective date', async () => {
    const w = world();
    await approveSopChange({ capaKey: 'CAPA-6', changeId: 'ch1', accountId: 'acc-qe' }, w.deps);
    const ask = (accountId, ids) => markTrained({ capaKey: 'CAPA-6', shift: 'B', operatorIds: ids, accountId }, w.deps);

    expect(await ask('acc-qe', OPS_B)).toMatchObject({ ok: false, code: 'NOT_SUPERVISOR' });
    expect(await ask('sup-b', ['OP-9999'])).toMatchObject({ ok: false, code: 'NOT_ON_ROSTER' });

    const six = await ask('sup-b', OPS_B.slice(0, 6));
    expect(six).toMatchObject({ ok: true, trained: 6, active: 7, required: 7, clockStarting: false });
    expect(w.verified).toEqual([]);
    expect(w.db.training.filter((t) => t.version === 5)).toHaveLength(6);
    expect(w.db.training.find((t) => t.version === 5)).toMatchObject({ sopCode: 'SOP-L2-S35', completedOn: TODAY, markedBy: 'sup-b', batchId: 'b1' });

    const all = await ask('sup-b', [OPS_B[6]]);
    expect(all).toMatchObject({ ok: true, trained: 7, pct: 100, clockStarting: true });
    expect(w.verified).toEqual([TODAY]);
    expect(w.jira.moved).toContainEqual(['CAPA-102', 'done', null]); // shift B's task is finished

    // The verification run reads the same rows: E = later of publish day and the 90% day.
    const approved = w.db.changes[0];
    const e = effectiveDateFor({ sopChange: approved, activeOperators: OPS_B, training: w.db.training, stationCode: 'L2_S35', shift: 'B', asOf: TODAY });
    expect(e.date).toBe(TODAY);
  });

  it('is refused before a person approved the change', async () => {
    const w = world({ supervisors: {} });
    expect(await markTrained({ capaKey: 'CAPA-6', shift: 'B', operatorIds: OPS_B, accountId: 'x' }, w.deps)).toMatchObject({ ok: false, code: 'NOT_APPROVED' });
    expect(supervisorKey('L2_S35', 'B')).toBe('L2|B');
  });
});
