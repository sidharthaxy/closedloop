// Uploaded ML station scores: the check before saving, versions, the switch back, and that real
// scores are never touched by demo removal.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkScores, previousTarget, rowsForStations, SCORE_COLUMNS } from '../src/engine/mlScores.js';
import { cardState, checkUpload, confirmUpload, deleteOne, switchTo } from '../src/jobs/mlScoreUpload.js';
import { rankStations } from '../src/actions/views.js';

const BUNDLED = readFileSync('ml/ml_station_scores.csv', 'utf8');
const KNOWN = BUNDLED.trim().split('\n').slice(1).map((l) => l.split(',')[0]);
const csv = (rows) => [SCORE_COLUMNS.join(','), ...rows.map((r) => r.join(','))].join('\n');
const GOOD = csv([['L2_S32', 0.6, 0.25, 5000, '2026-06-15', '2026-12-07'], ['L2_S15', 0.4, 0.25, 5000, '2026-06-15', '2026-12-07']]);

describe('the check before saving', () => {
  it('accepts the bundled scores file', () => {
    const r = checkScores({ csvText: BUNDLED, knownCodes: KNOWN });
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual([]);
    expect(r.summary).toMatchObject({ stations: 25, mcc: 0.452037, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07', top: { station: 'L2_S32' } });
  });

  it.each([
    ['wrong columns', 'station,share\nL2_S32,1', /columns must be exactly station_code, shap_share, model_mcc, rows_scored, trained_from, trained_to/],
    ['columns out of order', 'shap_share,station_code,model_mcc,rows_scored,trained_from,trained_to\n1,L2_S32,0.2,1,2026-01-05,2026-01-05', /in that order/],
    ['bad station code', csv([['Line2', 1, 0.2, 10, '2026-06-15', '2026-12-07']]), /does not look like L<line>_S<station>/],
    ['duplicate station', csv([['L2_S32', 0.5, 0.2, 10, '2026-06-15', '2026-12-07'], ['L2_S32', 0.5, 0.2, 10, '2026-06-15', '2026-12-07']]), /appears twice/],
    ['share above 1', csv([['L2_S32', 1.2, 0.2, 10, '2026-06-15', '2026-12-07']]), /shap_share "1.2" must be a number from 0 to 1/],
    ['shares not summing to 1', csv([['L2_S32', 0.6, 0.2, 10, '2026-06-15', '2026-12-07'], ['L2_S15', 0.3, 0.2, 10, '2026-06-15', '2026-12-07']]), /add up to 1 \(±0.001\); they add up to 0.9000/],
    ['two MCC values', csv([['L2_S32', 0.6, 0.2, 10, '2026-06-15', '2026-12-07'], ['L2_S15', 0.4, 0.3, 10, '2026-06-15', '2026-12-07']]), /model_mcc \(one model, one MCC\) must be the same on every row/],
    ['bad date', csv([['L2_S32', 1, 0.2, 10, '2026-02-30', '2026-12-07']]), /trained_from "2026-02-30" must be a date/],
    ['empty file', '', /empty/],
    ['header only', SCORE_COLUMNS.join(','), /no station rows/],
  ])('refuses %s', (_, text, message) => {
    const r = checkScores({ csvText: text, knownCodes: KNOWN });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(message);
  });

  it('accepts shares within ±0.001 of 1', () => {
    const r = checkScores({ csvText: csv([['L2_S32', 0.6005, 0.2, 10, '2026-06-15', '2026-12-07'], ['L2_S15', 0.4, 0.2, 10, '2026-06-15', '2026-12-07']]), knownCodes: KNOWN });
    expect(r.ok).toBe(true);
  });

  it('lists unknown stations as a warning, not an error', () => {
    const r = checkScores({ csvText: csv([['L2_S32', 0.7, 0.2, 10, '2026-06-15', '2026-12-07'], ['L9_S1', 0.3, 0.2, 10, '2026-06-15', '2026-12-07']]), knownCodes: KNOWN });
    expect(r.ok).toBe(true);
    expect(r.summary.unknown).toEqual(['L9_S1']);
    expect(r.warnings[0]).toMatch(/1 station ClosedLoop does not know yet: L9_S1/);
  });

  it('reads model_card.json and refuses one that does not match the scores', () => {
    const card = JSON.stringify({ version: 3, date: '2026-12-16', model_mcc: 0.25, old_mcc: 0.1, new_mcc: 0.2, decision: 'PROMOTE', rows: 5000 });
    expect(checkScores({ csvText: GOOD, cardText: card, knownCodes: KNOWN }).summary.card).toMatchObject({ version: 3, decision: 'PROMOTE' });
    const other = checkScores({ csvText: GOOD, cardText: JSON.stringify({ model_mcc: 0.4, decision: 'PROMOTE' }), knownCodes: KNOWN });
    expect(other.errors[0]).toMatch(/model_card.json is for another model: its MCC is 0.4, the scores file says 0.25/);
    const kept = checkScores({ csvText: GOOD, cardText: JSON.stringify({ decision: 'KEEP' }), knownCodes: KNOWN });
    expect(kept.errors[0]).toMatch(/decision was KEEP/);
    expect(checkScores({ csvText: GOOD, cardText: '{oops', knownCodes: KNOWN }).errors[0]).toMatch(/not valid JSON/);
  });
});

/** In-memory ml_score_versions / ml_score_events with the queries' behaviour. */
function fakeStore() {
  const versions = [];
  const events = [];
  let n = 0;
  const event = (action, versionId, previousVersionId, accountId) => events.unshift({ id: `e${++n}`, action, versionId, previousVersionId, accountId, at: `2026-12-16 10:00:${String(n).padStart(2, '0')}` });
  const db = {
    listVersions: async ({ includeDeleted = false } = {}) => [...versions].filter((v) => includeDeleted || !v.deleted).sort((a, b) => b.version - a.version).map((v) => ({ ...v })),
    deleteVersion: async (id, accountId) => {
      const before = versions.find((v) => v.active)?.id ?? null;
      const v = versions.find((x) => x.id === id);
      Object.assign(v, { active: false, rows: [], deleted: true });
      event('DELETED', id, before, accountId);
    },
    listEvents: async () => events.map((e) => ({ ...e })),
    demoScoresSummary: async () => null,
    saveVersion: async ({ version, summary, rows, card, accountId }) => {
      const before = versions.find((v) => v.active)?.id ?? null;
      versions.forEach((v) => { v.active = false; });
      const id = `v${version}`;
      versions.push({ id, version, active: true, mcc: summary.mcc, rowsScored: summary.rowsScored, trainedFrom: summary.trainedFrom, trainedTo: summary.trainedTo, stations: rows.length, card, uploadedBy: accountId, uploadedAt: '2026-12-16 10:00:00', rows, demo: false });
      event('UPLOADED', id, before, accountId);
    },
    switchVersion: async (targetId, accountId) => {
      const before = versions.find((v) => v.active)?.id ?? null;
      versions.forEach((v) => { v.active = v.id === targetId; });
      event('SWITCHED', targetId, before, accountId);
    },
  };
  return { db, versions, events };
}

const deps = (store, admin = true) => ({ db: store.db, loadStations: async () => KNOWN.map((code, i) => ({ id: `s${i}`, code })), displayNames: async () => ({ 'acc-1': 'Asha', 'acc-2': 'Ravi' }), isAdmin: async () => admin });

describe('versions and the switch back', () => {
  const second = csv([['L2_S32', 0.5, 0.31, 6000, '2026-09-07', '2027-03-01'], ['L2_S15', 0.5, 0.31, 6000, '2026-09-07', '2027-03-01']]);

  it('saves nothing on check, and only the files that were checked', async () => {
    const s = fakeStore();
    const check = await checkUpload({ csv: GOOD, card: '' }, deps(s));
    expect(check).toMatchObject({ ok: true, nextVersion: 1 });
    expect(s.versions).toHaveLength(0);
    const swapped = await confirmUpload({ csv: second, card: '', token: check.token, accountId: 'acc-1' }, deps(s));
    expect(swapped).toMatchObject({ ok: false, errors: [expect.stringMatching(/not the files that were checked/)] });
    expect(await confirmUpload({ csv: GOOD, card: '', token: check.token, accountId: null }, deps(s))).toMatchObject({ ok: false });
    expect(s.versions).toHaveLength(0);
    expect(await confirmUpload({ csv: GOOD, card: '', token: check.token, accountId: 'acc-1' }, deps(s))).toMatchObject({ ok: true, version: 1 });
    expect(s.versions).toMatchObject([{ version: 1, active: true, demo: false, uploadedBy: 'acc-1' }]);
  });

  it('keeps the previous version, switches back in one click, and records each change', async () => {
    const s = fakeStore();
    for (const [file, who] of [[GOOD, 'acc-1'], [second, 'acc-2']]) {
      const c = await checkUpload({ csv: file, card: '' }, deps(s));
      await confirmUpload({ csv: file, card: '', token: c.token, accountId: who }, deps(s));
    }
    let card = await cardState({ accountId: 'acc-1' }, deps(s));
    expect(card.inUse).toMatchObject({ source: 'UPLOADED', version: 2, mcc: 0.31, rowsScored: 6000, trainedFrom: '2026-09-07', trainedTo: '2027-03-01', uploadedBy: 'Ravi' });
    expect(card.versions.map((v) => [v.version, v.active])).toEqual([[2, true], [1, false]]);
    expect(card.switchBack).toEqual({ targetId: 'v1', label: 'version 1' });
    expect(card.canSwitch).toBe(true);

    expect(await switchTo({ targetId: card.switchBack.targetId, accountId: 'acc-1' }, deps(s))).toMatchObject({ ok: true, active: 1 });
    card = await cardState({ accountId: 'acc-1' }, deps(s));
    expect(card.inUse).toMatchObject({ version: 1, mcc: 0.25 });
    expect(card.switchBack).toEqual({ targetId: 'v2', label: 'version 2' });
    expect(card.history.map((h) => `${h.text} · ${h.by}`)).toEqual([
      'Switched to version 1 · Asha', 'Version 2 uploaded and made active · Ravi', 'Version 1 uploaded and made active · Asha',
    ]);

    await switchTo({ targetId: null, accountId: 'acc-1' }, deps(s));
    card = await cardState({ accountId: 'acc-1' }, deps(s));
    expect(card.inUse).toBeNull();
    expect(card.switchBack).toEqual({ targetId: 'v1', label: 'version 1' });
    await switchTo({ targetId: 'v1', accountId: 'acc-1' }, deps(s));
    expect((await cardState({ accountId: 'acc-1' }, deps(s))).switchBack).toEqual({ targetId: null, label: 'plain failure rate' });
    s.db.demoScoresSummary = async () => ({ stations: 25, mcc: 0.45, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' });
    expect((await cardState({ accountId: 'acc-1' }, deps(s))).switchBack).toEqual({ targetId: null, label: "the demo factory's bundled scores" });
  });

  it('lets only an admin switch', async () => {
    const s = fakeStore();
    const c = await checkUpload({ csv: GOOD, card: '' }, deps(s));
    await confirmUpload({ csv: GOOD, card: '', token: c.token, accountId: 'acc-1' }, deps(s));
    const r = await switchTo({ targetId: null, accountId: 'acc-2' }, deps(s, false));
    expect(r).toMatchObject({ ok: false, errors: [expect.stringMatching(/project administrator or a Jira administrator/)] });
    expect(s.versions[0].active).toBe(true);
    expect((await cardState({ accountId: 'acc-2' }, deps(s, false))).canSwitch).toBe(false);
  });

  it('shows the demo bundled scores, or nothing (plain failure rate), when no upload is active', async () => {
    const s = fakeStore();
    expect((await cardState({ accountId: 'acc-1' }, deps(s))).inUse).toBeNull();
    s.db.demoScoresSummary = async () => ({ stations: 25, mcc: 0.452037, rowsScored: 5000, trainedFrom: '2026-06-15', trainedTo: '2026-12-07' });
    expect((await cardState({ accountId: 'acc-1' }, deps(s))).inUse).toMatchObject({ source: 'DEMO', version: null, mcc: 0.45 });
  });

  it('switch back is empty with no history', () => {
    expect(previousTarget([], [])).toBeNull();
  });
});

describe('delete version', () => {
  const upload = async (s, file, who = 'acc-1') => {
    const c = await checkUpload({ csv: file, card: '' }, deps(s));
    return confirmUpload({ csv: file, card: '', token: c.token, accountId: who }, deps(s));
  };
  const other = csv([['L2_S32', 0.5, 0.31, 6000, '2026-09-07', '2027-03-01'], ['L2_S15', 0.5, 0.31, 6000, '2026-09-07', '2027-03-01']]);

  it('admins only; the version leaves the list, its history line stays, and numbers are never reused', async () => {
    const s = fakeStore();
    await upload(s, GOOD);
    expect(await deleteOne({ versionId: 'v1', accountId: 'acc-2' }, deps(s, false))).toMatchObject({ ok: false, errors: [expect.stringMatching(/administrator/)] });
    expect(await deleteOne({ versionId: 'v1', accountId: 'acc-1' }, deps(s))).toEqual({ ok: true, deleted: 1, wasActive: true });
    const card = await cardState({ accountId: 'acc-1' }, deps(s));
    expect(card.inUse).toBeNull();
    expect(card.versions).toEqual([]);
    expect(card.switchBack).toBeNull();
    expect(card.history.map((h) => h.text)).toEqual(['Version 1 deleted', 'Version 1 uploaded and made active']);
    expect(await deleteOne({ versionId: 'v1', accountId: 'acc-1' }, deps(s))).toMatchObject({ ok: false });
    expect(await upload(s, other)).toMatchObject({ ok: true, version: 2 });
  });

  it('deleting an inactive version keeps the one in use', async () => {
    const s = fakeStore();
    await upload(s, GOOD);
    await upload(s, other);
    expect(await deleteOne({ versionId: 'v1', accountId: 'acc-1' }, deps(s))).toEqual({ ok: true, deleted: 1, wasActive: false });
    const card = await cardState({ accountId: 'acc-1' }, deps(s));
    expect(card.inUse).toMatchObject({ version: 2 });
    expect(card.switchBack).toBeNull();
  });
});

describe('the agent uses whichever scores are active', () => {
  const stations = [{ id: 'a', code: 'L2_S32' }, { id: 'b', code: 'L2_S15' }, { id: 'c', code: 'L2_S18' }];
  const now = stations.map((s) => ({ stationId: s.id, shift: 'A', parts: 8000, defects: 40, weeks: 4 }));

  it('maps an uploaded version onto the stations by code and says its version and MCC', () => {
    const version = { version: 2, rows: [{ stationCode: 'L2_S15', shapShare: 0.7, modelMcc: 0.31, rowsScored: 6000, trainedFrom: '2026-09-07', trainedTo: '2027-03-01' }, { stationCode: 'L9_S1', shapShare: 0.3, modelMcc: 0.31, rowsScored: 6000, trainedFrom: '2026-09-07', trainedTo: '2027-03-01' }] };
    const ml = rowsForStations(version, stations);
    expect(ml).toEqual([{ stationId: 'b', shapShare: 0.7, modelMcc: 0.31, rowsScored: 6000, trainedFrom: '2026-09-07', trainedTo: '2027-03-01' }]);
    const r = rankStations({ line: 'L2', from: '2026-11-16', to: '2026-12-07', stations, now, prev: [], defects: [], ml, mlSource: { source: 'UPLOADED', version: 2 }, asOf: '2026-12-16' });
    expect(r.method).toBe('ML_SHAP');
    expect(r.model).toMatchObject({ source: 'UPLOADED', version: 2, scores: 'version 2', mcc: 0.31 });
    expect(r.methodNote).toMatch(/\(version 2, MCC 0\.31\)/);
    expect(r.source[0]).toBe('ml_score_versions');
  });
});

describe('real scores are never touched by demo removal or undo', () => {
  it('only src/db/mlScoreQueries.js writes ml_score_versions or ml_score_events', () => {
    const walk = (p) => (statSync(p).isDirectory() ? readdirSync(p).flatMap((x) => walk(join(p, x))) : [p]);
    const writers = walk('src').filter((f) => f.endsWith('.js')).filter((f) => /(DELETE|UPDATE|INSERT)[^`'"]*ml_score_(versions|events)/i.test(readFileSync(f, 'utf8')));
    expect(writers).toEqual(['src/db/mlScoreQueries.js']);
    const q = readFileSync('src/db/mlScoreQueries.js', 'utf8');
    expect(q).not.toMatch(/DELETE\s+FROM/i); // "Delete version" is a soft delete
    expect(q).toMatch(/demo\)\s*\n\s*VALUES \([^)]*FALSE\)/);
  });
});
