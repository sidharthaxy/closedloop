import { describe, it, expect } from 'vitest';
import { effectiveDate, coverageDate, toDay } from '../src/engine/effectiveDate.js';

const ops = (n) => Array.from({ length: n }, (_, i) => `OP${String(i + 1).padStart(3, '0')}`);
// Operator i (1-based) finished training on 2026-03-(i), so coverage grows by one a day.
const trainedByDay = (ids) => ids.map((id, i) => ({ operatorId: id, completedAt: `2026-03-${String(i + 1).padStart(2, '0')}` }));

describe('coverageDate', () => {
  it('is the day the 90% threshold is reached', () => {
    // 10 operators → need ceil(10 x 0.9) = 9; the 9th completion is on 2026-03-09.
    const ids = ops(10);
    expect(coverageDate(ids, trainedByDay(ids))).toBe('2026-03-09');
  });

  it('uses integer maths: 70 operators need exactly 63', () => {
    // 0.9 x 70 = 63.00000000000001 in floating point, which would round up to 64.
    // ceil(70 x 90 / 100) = ceil(63) = 63 → 63 completions are enough.
    const ids = ops(70);
    const recs = ids.slice(0, 63).map((id) => ({ operatorId: id, completedAt: '2026-04-01' }));
    expect(coverageDate(ids, recs)).toBe('2026-04-01');
  });

  it('unknown is not zero: missing records keep the date waiting', () => {
    // 10 operators, 8 trained, 2 with no record → 8 < 9 → null (not "trained", not "0%").
    const ids = ops(10);
    expect(coverageDate(ids, trainedByDay(ids.slice(0, 8)))).toBeNull();
  });

  it('demo story: Shift B 57% trained has no coverage date', () => {
    // 7 operators, 4 trained = 57%; need ceil(7 x 0.9) = 7.
    const ids = ops(7);
    expect(coverageDate(ids, trainedByDay(ids.slice(0, 4)))).toBeNull();
  });

  it('ignores records for other operators and incomplete records', () => {
    const ids = ops(2); // need ceil(1.8) = 2
    const recs = [
      { operatorId: 'OP001', completedAt: '2026-03-01' },
      { operatorId: 'OP002', completedAt: null },
      { operatorId: 'SOMEONE_ELSE', completedAt: '2026-03-01' },
    ];
    expect(coverageDate(ids, recs)).toBeNull();
  });
});

describe('effectiveDate', () => {
  const ids = ops(10); // coverage reached 2026-03-09 (see above)

  it('is the training date when the SOP was published first', () => {
    expect(effectiveDate({ sopPublishedAt: '2026-03-05', affectedOperatorIds: ids, trainingRecords: trainedByDay(ids) }))
      .toBe('2026-03-09');
  });

  it('is the SOP date when training finished first', () => {
    expect(effectiveDate({ sopPublishedAt: '2026-03-20T10:00:00Z', affectedOperatorIds: ids, trainingRecords: trainedByDay(ids) }))
      .toBe('2026-03-20');
  });

  it('is null when training is unknown', () => {
    expect(effectiveDate({ sopPublishedAt: '2026-03-05', affectedOperatorIds: ids, trainingRecords: [] })).toBeNull();
    expect(effectiveDate({ sopPublishedAt: '2026-03-05', affectedOperatorIds: [], trainingRecords: [] })).toBeNull();
  });

  it('is null when the SOP is not published', () => {
    expect(effectiveDate({ sopPublishedAt: null, affectedOperatorIds: ids, trainingRecords: trainedByDay(ids) })).toBeNull();
  });
});

describe('toDay', () => {
  it('normalises dates', () => {
    expect(toDay('2026-03-05')).toBe('2026-03-05');
    expect(toDay(new Date(Date.UTC(2026, 2, 5, 23)))).toBe('2026-03-05');
    expect(toDay('not a date')).toBeNull();
  });
});
