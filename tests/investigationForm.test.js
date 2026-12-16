// Rovo unavailable: the panel's fill-in form runs the agent's own action code, so the same rules hold.
import { describe, expect, it } from 'vitest';
import { formFor, submitForm } from '../src/capa/investigationForm.js';
import { proposeRootCauseBody } from '../src/actions/proposeRootCause.js';

const capa = { issueKey: 'CAPA-1', stage: 'OPEN', stationCode: 'L2_S32', shift: 'B', defectCode: 'TORQUE', n0: 1000, x0: 10, spikeStart: '2026-01-05', reopenCount: 0 };
function fakeDb(extra = {}) {
  const proposals = [];
  return {
    proposals,
    getCapa: async (k) => (k === 'CAPA-1' ? capa : null),
    proposalsOf: async () => proposals,
    insertProposal: async (p) => { proposals.push({ ...p, round: p.round }); },
    ...extra,
  };
}
const sopPage = async () => ({ page: { title: 'SOP-L2-S32' }, sop: { steps: [{ stepNo: 1, instruction: 'Fit the bracket' }, { stepNo: 4, instruction: 'Torque the bolt' }] } });
const when = async () => ({ asOf: '2026-03-01' });

describe('investigation form', () => {
  it('offers every cause category and the SOP steps', async () => {
    const f = await formFor('CAPA-1', { db: fakeDb(), when, sopPage });
    expect(f.ok).toBe(true);
    expect(f.categories.map((c) => c.id)).toContain('OPERATOR_ERROR');
    expect(f.steps).toEqual([{ stepNo: 1, instruction: 'Fit the bracket' }, { stepNo: 4, instruction: 'Torque the bolt' }]);
  });

  it('refuses "operator error" alone, exactly as the agent action does, and drafts nothing', async () => {
    const db = fakeDb();
    let drafted = false;
    const propose = (p, c) => proposeRootCauseBody(p, c, db, { addComment: async () => true }, async () => null, { via: 'panel' });
    const r = await submitForm({ capaKey: 'CAPA-1', accountId: 'acc', form: { category: 'OPERATOR_ERROR', systemicCause: 'operator error', stepNo: 4, newText: 'x'.repeat(20), reason: 'y'.repeat(20) } },
      { db, propose, draft: async () => { drafted = true; return { saved: true }; } });
    expect(r.ok).toBe(false);
    expect(r.part).toBe('cause');
    expect(drafted).toBe(false);
    expect(db.proposals).toHaveLength(0);
  });

  it('saves the cause, then drafts the change citing the CAPA numbers and the new cause', async () => {
    const db = fakeDb();
    let draftArgs = null;
    const propose = (p, c) => proposeRootCauseBody(p, c, db, { addComment: async () => true }, async () => null, { via: 'panel' });
    const r = await submitForm({ capaKey: 'CAPA-1', accountId: 'acc', form: { category: 'METHOD', systemicCause: 'Step 4 gives no torque check, so a loose bolt passes', stepNo: 4, newText: 'Torque the bolt and check the mark', reason: 'Shift B rate rose from 1.0 per 100' } },
      { db, propose, draft: async (p, c) => { draftArgs = { p, c }; return { saved: true, draftId: 'd1' }; } });
    expect(r).toMatchObject({ ok: true, causeSaved: true, draftId: 'd1' });
    expect(db.proposals).toHaveLength(1);
    expect(draftArgs.c.accountId).toBe('acc');
    expect(draftArgs.p.evidenceIds).toEqual(['capa:CAPA-1:baseline', 'capa:CAPA-1:spike', 'shifts:CAPA-1', `proposal:${db.proposals[0].id}`]);
  });

  it('keeps the recorded cause when asked, and reports a refused change in plain words', async () => {
    const db = fakeDb();
    let proposed = false;
    const r = await submitForm({ capaKey: 'CAPA-1', accountId: 'acc', form: { keepRecordedCause: true, stepNo: 4, newText: 'short', reason: 'y'.repeat(20) } },
      { db, propose: async () => { proposed = true; return {}; }, draft: async () => ({ ok: false, error: { code: 'NO_TEXT', message: 'newText must be…' } }) });
    expect(proposed).toBe(false);
    expect(r).toMatchObject({ ok: false, part: 'change', message: 'Write the full new wording of the step (at least 10 characters).' });
  });

  it('the Jira comment says it was entered on the panel, not by the agent', async () => {
    const { proposalComment } = await import('../src/actions/proposeRootCause.js');
    const text = JSON.stringify(proposalComment({ capa, category: 'METHOD', systemicCause: 's', via: 'panel' }));
    expect(text).toContain('entered in the ClosedLoop CAPA panel');
    expect(text).not.toContain('proposed by the ClosedLoop agent');
  });
});
