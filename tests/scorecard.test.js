import { describe, expect, it } from 'vitest';
import { attempts, scorecardView } from '../src/engine/scorecard.js';

const capa = (k, extra = {}) => ({ issueKey: k, stage: 'CLOSED', spikeStart: '2026-01-05', rootCauseCategory: null, ...extra });
const v = (capaKey, checkpoint, verdict, asOf) => ({ capaKey, checkpoint, verdict, asOf });

describe('scorecard', () => {
  const capas = [
    capa('CAPA-1', { rootCauseCategory: 'METHOD' }),
    capa('CAPA-2', { rootCauseCategory: 'EQUIPMENT' }),
    capa('CAPA-3', { rootCauseCategory: 'OPERATOR_ERROR', stage: 'VERIFY' }),
    capa('CAPA-4', { rootCauseCategory: 'OPERATOR_ERROR', stage: 'CLOSED_MANUAL' }),
    capa('CAPA-5', { stage: 'UNDONE', rootCauseCategory: 'METHOD' }),
    capa('CAPA-6', { stage: 'VERIFY' }),
  ];
  const verdicts = [
    v('CAPA-1', 30, 'HOLDING', '2026-02-10'), v('CAPA-1', 90, 'FIXED', '2026-04-11'),
    v('CAPA-2', 90, 'FIXED', '2026-04-25'),
    // CAPA-3: closed on operator error, came back at day 60, then a METHOD fix held.
    v('CAPA-3', 60, 'NOT_FIXED', '2026-03-01'), v('CAPA-3', 90, 'FIXED', '2026-07-01'),
    v('CAPA-5', 90, 'FIXED', '2026-04-11'),
    v('CAPA-6', 30, 'HOLDING', '2026-02-10'),
  ];
  const proposals = [{ capaKey: 'CAPA-3', round: 1, category: 'METHOD' }];

  it('counts attempts from verdicts: a reopen starts a new attempt with its own cause', () => {
    const a = attempts({ capas, verdicts, proposals });
    expect(a.map((x) => [x.key, x.round, x.category, x.outcome])).toEqual([
      ['CAPA-1', 0, 'METHOD', 'HELD'], ['CAPA-2', 0, 'EQUIPMENT', 'HELD'], ['CAPA-3', 0, 'OPERATOR_ERROR', 'FAILED'], ['CAPA-3', 1, 'METHOD', 'HELD'],
    ]);
    expect(a[0].days).toBe(90); // 2026-01-11 (end of the first spike week) to 2026-04-11
  });

  it('says it plainly first, keeps operator error apart, and links every number to its CAPAs', () => {
    const s = scorecardView({ capas, verdicts, proposals });
    expect(s.sentence).toBe('3 of 4 fixes held.');
    expect(s.note).toBe('The fix that failed blamed “operator error”.');
    expect(s.held.keys).toEqual(['CAPA-1', 'CAPA-2', 'CAPA-3']);
    expect(s.failed.keys).toEqual(['CAPA-3']);
    expect(s.byCategory.find((r) => r.category === 'METHOD')).toMatchObject({ held: ['CAPA-1', 'CAPA-3'], failed: [] });
    expect(s.byCategory.some((r) => r.category === 'OPERATOR_ERROR')).toBe(false);
    expect(s.operatorError).toEqual({ held: [], failed: ['CAPA-3'], checking: ['CAPA-4'] });
    expect(s.avgDays.keys).toEqual(['CAPA-1', 'CAPA-2', 'CAPA-3']);
    expect(s.avgDays.value).toBe(Math.round((90 + 104 + 171) / 3));
  });

  it('with no final verdict yet, says so', () => {
    expect(scorecardView({ capas: [capa('CAPA-9', { stage: 'VERIFY' })], verdicts: [] }).sentence).toBe('No fix has reached its day-90 check yet.');
  });
});

import { verdictSentence } from '../src/lib/present.js';

describe('slider card after a manager close', () => {
  it('says closed without proof, not reopened', () => {
    const capa = { stage: 'CLOSED_MANUAL', closedOn: '2027-03-15', effectiveDate: '2026-12-15', reopenCount: 1 };
    expect(verdictSentence(capa, { checkpoint: 60, verdict: 'NOT_FIXED', asOf: '2027-02-13' }))
      .toBe('Closed without proof by a manager on 2027-03-15, after a Not fixed check at day 60.');
    // The demo's operator-error CAPA, closed by hand before its checks: the checks still speak.
    expect(verdictSentence({ ...capa, closedOn: '2026-11-20', reopenCount: 0 }, { checkpoint: 30, verdict: 'HOLDING', asOf: '2027-01-14' }))
      .toMatch(/^Close to normal/);
  });
});
