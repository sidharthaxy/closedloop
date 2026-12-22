// The Overview's plant-wide trend (src/lib/trend.js): rates per line and for the whole plant, the
// as-of cut-off, and the CAPA markers.
import { describe, expect, it } from 'vitest';
import { plantTrend, ratePer100 } from '../src/lib/trend.js';

const row = (week, line, parts, defects) => ({ week, line, parts, defects });
const capa = (over = {}) => ({
  issueKey: 'CAPA-1', stationId: 's32', stationCode: 'L2_S32', stage: 'OPEN', spikeStart: '2026-01-12', outcome: null, closedOn: null, ...over,
});

const rows = [
  row('2026-01-12', 'L2', 1000, 30), row('2026-01-05', 'L1', 1000, 10), row('2026-01-05', 'L2', 1000, 20),
  row('2026-01-12', 'L1', 2000, 10), row('2026-01-05', 'L10', 500, 5), row('2026-01-19', 'L1', 1000, 1),
];

describe('ratePer100', () => {
  it('is 100 × defects / parts to two decimals, null with no parts', () => {
    expect(ratePer100(1, 3)).toBe(33.33);
    expect(ratePer100(0, 100)).toBe(0);
    expect(ratePer100(5, 0)).toBeNull();
  });
});

describe('plantTrend', () => {
  it('sorts weeks and groups by line, lines in natural order, null where a line made nothing', () => {
    const t = plantTrend({ rows, capas: [], asOf: '2026-12-31' });
    expect(t.weeks).toEqual(['2026-01-05', '2026-01-12', '2026-01-19']);
    expect(t.lines.map((l) => l.id)).toEqual(['L1', 'L2', 'L10']);
    expect(t.lines[0].rates).toEqual([1, 0.5, 0.1]);
    expect(t.lines[1].rates).toEqual([2, 3, null]);
    expect(t.lines[2].rates).toEqual([1, null, null]);
  });

  it('computes the plant from summed parts and defects, not an average of line rates', () => {
    const t = plantTrend({ rows, capas: [], asOf: '2026-12-31' });
    // Week 1: 35 bad of 2500. Week 2: 40 of 3000. Week 3: 1 of 1000.
    expect(t.plant).toEqual([1.4, 1.33, 0.1]);
  });

  it('never shows a week after the as-of date', () => {
    const t = plantTrend({ rows, capas: [], asOf: '2026-01-12' });
    expect(t.weeks).toEqual(['2026-01-05', '2026-01-12']);
    expect(t.plant).toHaveLength(2);
  });

  it('marks the spike week red and the FIXED close week green, with key and station', () => {
    const capas = [capa({ outcome: 'FIXED', closedOn: '2026-01-21', stage: 'CLOSED' })];
    const t = plantTrend({ rows, capas, asOf: '2026-12-31' });
    expect(t.markers).toEqual([
      { kind: 'detected', week: '2026-01-12', index: 1, key: 'CAPA-1', station: 'Line 2 · Station 32' },
      { kind: 'fixed', week: '2026-01-19', index: 2, key: 'CAPA-1', station: 'Line 2 · Station 32' },
    ]);
  });

  it('drops markers after the as-of date, before the first week, closures that are not FIXED, and undone CAPAs', () => {
    const capas = [
      capa({ issueKey: 'CAPA-2', spikeStart: '2026-02-02' }),
      capa({ issueKey: 'CAPA-3', spikeStart: '2025-12-01' }),
      capa({ issueKey: 'CAPA-4', outcome: 'CLOSED_MANUAL', closedOn: '2026-01-19', stage: 'CLOSED_MANUAL' }),
      capa({ issueKey: 'CAPA-5', stage: 'UNDONE' }),
      capa({ issueKey: 'CAPA-6', outcome: 'FIXED', closedOn: '2026-01-20', stage: 'CLOSED' }),
    ];
    const t = plantTrend({ rows, capas, asOf: '2026-01-19' });
    expect(t.markers.map((m) => `${m.kind}:${m.key}`)).toEqual(['detected:CAPA-4', 'detected:CAPA-6']);
  });

  it('is empty without line data', () => {
    expect(plantTrend({ rows: [], capas: [capa()], asOf: '2026-12-31' })).toEqual({ weeks: [], lines: [], plant: [], markers: [] });
  });
});
