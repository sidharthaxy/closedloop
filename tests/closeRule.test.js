import { describe, expect, it } from 'vitest';
import { closeCheck, currentCause, unprovenClosures } from '../src/engine/closeRule.js';

const CAPA = { issueKey: 'CAPA-7', stage: 'VERIFY', reopenCount: 0, rootCauseCategory: null, systemicCause: null };
const METHOD = { id: 'p1', round: 0, category: 'METHOD', systemicCause: 'Step 4 of SOP-L2-S32 v4 gives no torque value, only a click.' };
const REASON = 'Station L2_S32 was removed from the line on 2027-02-01, so no more parts.';
const v = (checkpoint, verdict, asOf) => ({ checkpoint, verdict, asOf });

describe('close rule', () => {
  it('a FIXED latest verdict is proof; HOLDING or an earlier FIXED is not', () => {
    expect(closeCheck({ capa: CAPA, verdicts: [v(30, 'HOLDING', '2027-01-14'), v(90, 'FIXED', '2027-03-15')] }).fixed).toBe(true);
    expect(closeCheck({ capa: CAPA, verdicts: [v(30, 'HOLDING', '2027-01-14')] }).fixed).toBe(false);
    expect(closeCheck({ capa: CAPA, verdicts: [v(90, 'FIXED', '2027-03-15'), v(30, 'NOT_FIXED', '2027-05-01')] }).fixed).toBe(false);
  });

  it('operator error alone never qualifies for a manager close', () => {
    const opError = { ...CAPA, rootCauseCategory: 'OPERATOR_ERROR', systemicCause: null };
    const r = closeCheck({ capa: opError, isManager: true, reason: REASON });
    expect(r.manager.allowed).toBe(false);
    expect(r.manager.problems.join(' ')).toMatch(/only blames a person/);
    const blame = closeCheck({ capa: CAPA, proposals: [{ ...METHOD, category: 'OPERATOR_ERROR', systemicCause: 'Operator error.' }], isManager: true, reason: REASON });
    expect(blame.manager.allowed).toBe(false);
  });

  it('a manager with a systemic cause and a written reason may close without proof', () => {
    const r = closeCheck({ capa: CAPA, proposals: [METHOD], isManager: true, reason: REASON });
    expect(r).toMatchObject({ fixed: false, systemic: true, manager: { allowed: true, problems: [] } });
  });

  it('refuses a non-manager, a short reason, a reason that blames, operator ids and a closed CAPA', () => {
    const p = (o) => closeCheck({ capa: CAPA, proposals: [METHOD], isManager: true, reason: REASON, ...o }).manager.problems.join(' ');
    expect(p({ isManager: false })).toMatch(/project or Jira administrator/);
    expect(p({ reason: 'done' })).toMatch(/at least 30/);
    expect(p({ reason: 'Operator error on shift B, the operator was careless again.' })).toMatch(/blames a person/);
    expect(p({ reason: `${REASON} OP-232201 left.` })).toMatch(/operator ids/);
    expect(p({ capa: { ...CAPA, stage: 'CLOSED' } })).toMatch(/already closed/);
  });

  it('the cause is the current round\'s: a cause tried before a reopen does not count', () => {
    const reopened = { ...CAPA, reopenCount: 1 };
    expect(currentCause(reopened, [METHOD])).toBeNull();
    expect(currentCause(reopened, [METHOD, { ...METHOD, id: 'p2', round: 1, category: 'EQUIPMENT' }])).toMatchObject({ category: 'EQUIPMENT', id: 'p2' });
    expect(currentCause({ ...CAPA, rootCauseCategory: 'METHOD', systemicCause: METHOD.systemicCause }, [])).toMatchObject({ source: 'capa' });
  });

  it('the daily check flags Done CAPAs with neither a FIXED verdict nor a manager close of this round', () => {
    const capas = [
      { issueKey: 'CAPA-1', stage: 'CLOSED', reopenCount: 0 },
      { issueKey: 'CAPA-2', stage: 'CLOSED_MANUAL', reopenCount: 0 },
      { issueKey: 'CAPA-3', stage: 'CLOSED_MANUAL', reopenCount: 0 },
      { issueKey: 'CAPA-4', stage: 'CLOSED_MANUAL', reopenCount: 1 },
      { issueKey: 'CAPA-5', stage: 'UNDONE', reopenCount: 0 },
    ];
    const verdictsByKey = new Map([['CAPA-1', [v(90, 'FIXED', '2027-03-15')]]]);
    const closures = [{ capaKey: 'CAPA-3', basis: 'MANAGER', round: 0 }, { capaKey: 'CAPA-4', basis: 'MANAGER', round: 0 }];
    const done = ['CAPA-1', 'CAPA-2', 'CAPA-3', 'CAPA-4', 'CAPA-5', 'CAPA-9'].map((key) => ({ key }));
    expect(unprovenClosures({ done, capas, verdictsByKey, closures })).toEqual([
      { key: 'CAPA-2', why: 'NO_PROOF' }, { key: 'CAPA-4', why: 'NO_PROOF' }, { key: 'CAPA-9', why: 'NO_CAPA_ROW' },
    ]);
  });
});
