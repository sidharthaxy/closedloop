// Dev-only M7 test fixture (Demo tab, hidden in production): line L9 with two CAPAs whose SOP
// change is approved and published and whose roster is 90% trained, so the time slider can be
// checked before SOP approval (M6) exists. See src/demo/m7Fixture.js for the numbers.
//
// Every row is tagged with one import batch (kind 'fixture'), so "Undo import" removes it all and
// closes both CAPAs in Jira. Creates its Jira issues as the app (queue job).

import { randomUUID } from 'node:crypto';
import * as importDb from '../db/importQueries.js';
import * as detectionDb from '../db/detectionQueries.js';
import { insertApprovedSopChange } from '../db/fixtureQueries.js';
import { setSetting } from '../db/queries.js';
import { buildM7Fixture, FIXTURE_LINE } from '../demo/m7Fixture.js';
import { capaJiraClient } from '../jira/capa.js';
import { doc, fmtInt, pct, STAGE } from '../jira/capaText.js';
import { loadConfig } from './detect.js';
import { runVerification } from './verify.js';
import { getAsOf, todayUtc } from '../lib/asOf.js';

const t = (s) => ({ type: 'text', text: s });
const p = (s) => ({ type: 'paragraph', content: [t(s)] });

function description(c, f) {
  return doc(
    { type: 'heading', attrs: { level: 3 }, content: [t('M7 test fixture (development only)')] },
    p(`Station ${c.stationCode}, shift ${c.shift}, defect code ${c.defectCode}. Loaded from the Demo tab to check verification before SOP approval exists. Remove it with Undo import on the Data tab.`),
    p(`Baseline ${c.baselineStart} to ${c.baselineEnd}: ${fmtInt(c.x0)} of ${fmtInt(c.n0)} parts = ${pct(c.x0 / c.n0)}. Spike ${c.spikeStart} to ${c.spikeEnd}: ${fmtInt(c.spikeX)} of ${fmtInt(c.spikeN)} = ${pct(c.ps)}.`),
    p(`Approved change: ${c.sopChange.sopCode} v${c.sopChange.newVersion}, published ${c.sopChange.publishedOn}. Post-fix weeks start ${f.firstPostWeek} and stay hidden until the slider reaches them.`),
    p(`Expected: ${Object.entries(c.expected).map(([d, v]) => `day ${d} ${v}`).join(', ')}.`),
  );
}

const defaultDeps = () => ({
  importDb,
  detectionDb,
  jira: capaJiraClient,
  insertApprovedSopChange,
  loadConfig: () => loadConfig(),
  save: (r) => setSetting('fixture.lastRun', JSON.stringify(r)),
  verify: async () => runVerification(await getAsOf(), { reason: 'fixture' }),
  today: todayUtc,
});

export async function loadM7FixtureJob(_body, deps = defaultDeps()) {
  const { jira, save } = deps;
  const importDb = deps.importDb; // eslint-disable-line no-shadow
  const detectionDb = deps.detectionDb; // eslint-disable-line no-shadow
  const run = { at: new Date().toISOString(), status: 'RUNNING', message: '', capas: [] };
  const cfg = await deps.loadConfig();
  if (!cfg.projectKey || !cfg.issueTypeId) {
    Object.assign(run, { status: 'NEEDS_SETUP', message: 'Run Setup first: the fixture creates two CAPA issues.' });
    await save(run);
    return run;
  }
  const stations = await importDb.loadStations();
  if (stations.some((s) => s.code.startsWith(`${FIXTURE_LINE}_`))) {
    Object.assign(run, { status: 'EXISTS', message: `Line ${FIXTURE_LINE} already exists: undo the fixture import first.` });
    await save(run);
    return run;
  }

  const f = buildM7Fixture(deps.today());
  const batchId = randomUUID();
  await importDb.createImport({
    id: batchId, kind: 'fixture', fileName: 'M7 test fixture (line L9)', header: '', totalChunks: 0, createdBy: null,
    runDetection: false, batchId, status: 'DONE',
  });
  const lineId = randomUUID();
  await importDb.insertLines([{ id: lineId, code: FIXTURE_LINE, name: 'Line 9 (M7 fixture)' }]);
  const ids = new Map(f.stations.map((s) => [s.code, randomUUID()]));
  await importDb.insertStations(f.stations.map((s) => ({ id: ids.get(s.code), lineId, code: s.code })));
  const sid = (code) => ids.get(code);
  await importDb.upsertProduction(f.production.map((r) => ({ ...r, stationId: sid(r.stationCode) })), batchId);
  const keys = f.production.map((r) => ({ stationId: sid(r.stationCode), week: r.week, shift: r.shift }));
  await importDb.replaceDefects(keys, f.defects.map((r) => ({ ...r, stationId: sid(r.stationCode) })), batchId);
  await importDb.upsertRoster(f.roster.map((r) => ({ ...r, stationId: sid(r.stationCode) })), batchId);
  await importDb.upsertTraining(f.training, batchId);
  // The weeks before today count as evaluated, so detection does not open a second CAPA for them.
  for (const s of f.stations) await detectionDb.setScannedThrough(sid(s.code), f.lastPreWeek);

  for (const c of f.capas) {
    const issue = await jira.createIssue({
      projectKey: cfg.projectKey,
      issueTypeId: cfg.issueTypeId,
      summary: `[M7 fixture] ${c.stationCode} shift ${c.shift}: ${c.defectCode} ${pct(c.ps)} vs baseline ${pct(c.x0 / c.n0)}`,
      description: description(c, f),
      property: {
        stage: c.stage, stationId: sid(c.stationCode), stationCode: c.stationCode, shift: c.shift, defectCode: c.defectCode,
        rootCause: { category: c.rootCauseCategory, systemicCause: null, proposedBy: null, pickedBy: null },
        reopenCount: 0, effectiveDate: null, sopPageId: null, sopVersionAtE: null, demo: false, fixture: 'M7',
      },
    });
    await detectionDb.insertCapa({
      issueKey: issue.key, stationId: sid(c.stationCode), stationCode: c.stationCode, defectCode: c.defectCode, shift: c.shift,
      stage: c.stage, baselineStart: c.baselineStart, baselineEnd: c.baselineEnd, n0: c.n0, x0: c.x0,
      spikeStart: c.spikeStart, spikeEnd: c.spikeEnd, spikeN: c.spikeN, spikeX: c.spikeX, ps: c.ps,
      rootCauseCategory: c.rootCauseCategory, batchId, demo: false,
    });
    await deps.insertApprovedSopChange({
      id: randomUUID(), capaKey: issue.key, pageId: 'fixture', baseVersion: c.sopChange.baseVersion, stepNo: c.sopChange.stepNo,
      afterText: c.sopChange.afterText, reason: c.sopChange.reason, sopCode: c.sopChange.sopCode, newVersion: c.sopChange.newVersion,
      publishedOn: c.sopChange.publishedOn, batchId,
    });
    if (c.stage === STAGE.CLOSED_MANUAL) {
      await jira.addComment(issue.key, doc(p('Closed as "operator error": refresher training on the same SOP, no systemic cause. (M7 fixture: ClosedLoop keeps verifying it.)')));
      await jira.transitionToCategory(issue.key, 'done');
      await detectionDb.updateCapa(issue.key, { outcome: 'CLOSED_MANUAL', closedOn: c.closedOn });
    }
    run.capas.push({ key: issue.key, station: c.stationCode, expected: c.expected });
  }
  Object.assign(run, {
    status: 'DONE',
    batchId,
    message: `Loaded line ${FIXTURE_LINE}: ${run.capas.map((c) => `${c.key} (${c.station})`).join(', ')}. E = ${f.effective}; post-fix weeks from ${f.firstPostWeek}.`,
  });
  await save(run);
  await deps.verify();
  return run;
}
