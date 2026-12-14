// Dev-only M5 agent fixture (Demo tab): four CSV files (line data, defects by code, roster,
// training) sent through the real import code as one batch, so one "Undo import" on the Data tab
// removes them all, then real detection opens the CAPA. See src/demo/agentFixture.js for the numbers.
//
// Each file is staged and checked exactly like a Data tab upload (finishImport: parse, cross-row and
// stored-data checks, write plan); a file with any error stops the fixture. The test SOP page in
// Confluence is created by the resolver (as the user) before this job is queued.

import { randomUUID } from 'node:crypto';
import * as importDb from '../db/importQueries.js';
import { setSetting } from '../db/queries.js';
import { chunkLines, splitLines } from '../engine/csv.js';
import { finishImport } from './importCsv.js';
import { detectJob, loadConfig } from './detect.js';
import { AGENT_FIXTURE_STATIONS, buildAgentFixture } from '../demo/agentFixture.js';
import { getSimDate, todayUtc } from '../lib/asOf.js';

export const AGENT_FIXTURE_KEY = 'fixture.agent';

const defaultDeps = () => ({
  db: importDb,
  loadConfig: () => loadConfig(),
  simDate: () => getSimDate(),
  today: todayUtc,
  detect: (importId) => detectJob({ reason: 'import', importId }),
  save: (r) => setSetting(AGENT_FIXTURE_KEY, JSON.stringify(r)),
});

const CHUNK_BYTES = 64_000; // the Data tab's chunk size, well under Forge SQL's 1 MiB request limit

/**
 * One file through the import code: create, stage in chunks as the Data tab does, check and write.
 * demo: the demo factory's files (every row, line and station written is tagged demo). Returns the imports row.
 */
export async function importText(db, { kind, fileName, text }, { batchId, id = randomUUID(), today, demo = false, createdBy = null }) {
  const [header, ...rows] = splitLines(text).filter((l) => l.length);
  const chunks = chunkLines(rows, 2, CHUNK_BYTES);
  await db.createImport({
    id, kind, fileName, header, totalChunks: chunks.length, createdBy, runDetection: false, batchId, status: 'RECEIVING', demo,
  });
  for (const [seq, c] of chunks.entries()) await db.putChunk(id, seq, c.firstLine, c.text);
  const imp = await db.getImport(id);
  await finishImport(imp, db, today);
  return db.getImport(id);
}

export async function loadAgentFixtureJob({ sopPageId = null } = {}, deps = defaultDeps()) {
  const { db } = deps;
  const run = { at: new Date().toISOString(), status: 'RUNNING', message: '', sopPageId, files: [] };
  const finish = async (status, message) => {
    Object.assign(run, { status, message });
    await deps.save(run);
    return run;
  };
  const cfg = await deps.loadConfig();
  if (!cfg.projectKey || !cfg.issueTypeId) return finish('NEEDS_SETUP', 'Run Setup first: detection opens a CAPA issue.');
  if (await deps.simDate()) return finish('SIMULATED', 'Go back to today on the Demo tab first: the fixture is built around today.');
  const taken = (await db.loadStations()).filter((s) => AGENT_FIXTURE_STATIONS.includes(s.code)).map((s) => s.code);
  if (taken.length) return finish('EXISTS', `${taken.join(', ')} already exist: undo the earlier agent fixture import on the Data tab first.`);

  const today = deps.today();
  const f = buildAgentFixture(today);
  const batchId = randomUUID();
  run.batchId = batchId;
  for (const [i, file] of f.files.entries()) {
    const row = await importText(db, file, { batchId, id: i === 0 ? batchId : randomUUID(), today });
    run.files.push({ kind: file.kind, fileName: file.fileName, status: row.status, message: row.message });
    if (row.status !== 'DONE') return finish('FAILED', `${file.fileName} was not imported (${row.status}): ${row.message}`);
  }
  // Detection after the defects file, as the Data tab does for a line file sent with its breakdown.
  const detection = await deps.detect(batchId);
  run.detection = { status: detection?.status ?? null, created: detection?.created ?? detection?.capasCreated ?? null };
  return finish('DONE', `Imported ${f.files.length} files as one batch (line ${f.weeks[0]} to ${f.weeks[f.weeks.length - 1]}); detection ran. Undo it on the Data tab.`);
}
