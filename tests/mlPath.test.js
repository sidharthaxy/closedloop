// The ML path: bundled station scores (ml/ml_station_scores.csv via npm run ml:bundle), the
// rank-stations ML_SHAP result and its fallback, and the Data tab credit.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ML_STATION_SCORES } from '../src/demo/mlStationScores.js';
import { rankStations } from '../src/actions/views.js';
import { ML_CREDIT_TEXT, mlCredit, mlRankingNote } from '../src/lib/mlCredit.js';

const L2 = ['L2_S12', 'L2_S15', 'L2_S18', 'L2_S21', 'L2_S24', 'L2_S27', 'L2_S30', 'L2_S32', 'L2_S34'];

describe('bundled ML station scores', () => {
  it('has the 25 demo stations, shares summing to 1, one model MCC and L2_S32 first', () => {
    expect(ML_STATION_SCORES).toHaveLength(25);
    const sum = ML_STATION_SCORES.reduce((a, r) => a + r.shapShare, 0);
    expect(sum).toBeCloseTo(1, 3);
    expect(new Set(ML_STATION_SCORES.map((r) => r.modelMcc))).toEqual(new Set([0.452037]));
    const top = [...ML_STATION_SCORES].sort((a, b) => b.shapShare - a.shapShare)[0];
    expect(top).toMatchObject({ stationCode: 'L2_S32', shapShare: 0.1275136, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' });
  });

  it('uses only codes the demo factory makes', () => {
    const factory = readFileSync('src/demo/factory.js', 'utf8');
    for (const r of ML_STATION_SCORES) expect(factory).toContain(`'${r.stationCode}'`);
  });
});

describe('rank-stations with the bundled scores', () => {
  const stations = L2.filter((c) => ML_STATION_SCORES.some((r) => r.stationCode === c)).map((code) => ({ id: `id-${code}`, code }));
  const now = stations.map((s) => ({ stationId: s.id, shift: 'A', parts: 8000, defects: s.code === 'L2_S32' ? 200 : 40, weeks: 4 }));
  const ml = ML_STATION_SCORES.filter((r) => r.stationCode.startsWith('L2_')).map((r) => ({ stationId: `id-${r.stationCode}`, ...r }));

  it('ranks L2_S32 first by SHAP share, with its percent, the model MCC, rows scored and training range', () => {
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations, now, prev: [], defects: [], ml, asOf: '2026-12-16' });
    expect(r.method).toBe('ML_SHAP');
    expect(r.ranked[0]).toMatchObject({ rank: 1, station: 'L2_S32', shapShare: 0.13, shapSharePercent: 12.75 });
    expect(r.model).toEqual({ kind: 'LightGBM with SHAP', trainedOn: "this plant's part data", scores: "the demo factory's bundled scores", version: null, source: 'DEMO', mcc: 0.45, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' });
    expect(r.methodNote).toBe(mlRankingNote(0.45));
    expect(r.methodNote).toMatch(/trained on this plant's part data \(the demo factory's bundled scores, MCC 0\.45\)/);
    expect(r.methodNote).toMatch(/where to look, not why/);
    expect(r.source).toContain('ml_station_scores');
  });

  it('falls back to plain failure rate and says so when no scores are loaded', () => {
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations, now, prev: [], defects: [], ml: [], asOf: '2026-12-16' });
    expect(r.method).toBe('FAILURE_RATE');
    expect(r.model).toBeUndefined();
    expect(r.methodNote).toMatch(/No ML scores are loaded for line L2, so stations are ranked by plain failure rate/);
    expect(r.ranked[0]).toMatchObject({ rank: 1, station: 'L2_S32', per100: 2.5 });
    expect(r.source).not.toContain('ml_station_scores');
  });
});

describe('the Data tab ML credit', () => {
  it('is shown only when station scores are loaded', () => {
    expect(mlCredit({ demoStations: 0 })).toBeNull();
    expect(mlCredit()).toBeNull();
    expect(mlCredit({ demoStations: 25 })).toBe(ML_CREDIT_TEXT);
    // An uploaded version has its own credit (not the demo model's MCC 0.45), still crediting SECOM.
    const up = mlCredit({ uploaded: { version: 2, mcc: 0.25, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' }, demoStations: 25 });
    expect(up).toMatch(/^Station scores come from version 2 of this plant's LightGBM model with SHAP explanations, uploaded on this tab \(MCC 0\.25, trained on part data from 2026-06-15 to 2026-12-07\)\./);
    expect(up).toMatch(/SECOM semiconductor dataset \(UCI ML Repository, CC BY 4\.0, McCann & Johnston, 2008\): MCC 0\.18, against 0\.14/);
    expect(up).not.toMatch(/0\.45/);
  });

  it('credits the demo model and SECOM exactly', () => {
    expect(ML_CREDIT_TEXT).toBe(
      "Station scores come from a LightGBM model with SHAP explanations, trained on this demo plant's synthetic part data (MCC 0.45). "
      + 'The method was validated on real production data from the SECOM semiconductor dataset (UCI ML Repository, CC BY 4.0, McCann & Johnston, 2008): '
      + 'MCC 0.18, against 0.14 for a simple baseline.',
    );
  });
});

describe('ml_part_scores', () => {
  // Its risks span only 0.33-0.35, so a top-risk list would mean nothing: nothing loads it.
  it('is never read or written outside the migration that creates the table', () => {
    const walk = (p) => (statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => walk(join(p, n))) : [p]);
    const users = walk('src').filter((f) => /\.(js|jsx)$/.test(f) && readFileSync(f, 'utf8').includes('ml_part_scores'));
    expect(users.sort()).toEqual(['src/db/migrations.js']);
  });
});
