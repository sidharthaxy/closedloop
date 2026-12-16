// The browser side of an import: read the CSV, cut it into chunks that fit one queue event, send
// them as a check-only import, wait for the check, and later confirm or cancel it. Nothing is
// saved until confirm(); a rejected file can only be cancelled.

import { invoke } from '@forge/bridge';
import { chunkLines, splitLines, stripBom } from '../../../src/engine/csv.js';
import { sleep, userError } from './ui.jsx';

const CHUNK_BYTES = 64_000; // JSON-encoded; a queue event may be at most 100 KB
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const POLL_MS = 1500;
const CHECK_DONE = new Set(['CHECKED', 'REJECTED', 'FAILED', 'CANCELLED']);
const WRITE_DONE = new Set(['DONE', 'REJECTED', 'FAILED', 'CANCELLED']);

async function waitForSetup() {
  for (let i = 0; i < 60; i += 1) {
    await sleep(3000);
    const s = await invoke('getSetupStatus');
    if (!s.pending.length && !s.missing.length) return;
  }
  throw userError('The database update is taking too long. Open the Setup tab and check it.');
}

async function poll(importId, done, onRow) {
  for (;;) {
    const row = await invoke('getImport', { importId });
    if (row.error) throw userError(row.error);
    onRow?.(row);
    if (done.has(row.status)) return row;
    await sleep(POLL_MS);
  }
}

/**
 * Sends one file as a check-only import and waits for the check. Returns the import row
 * (CHECKED, REJECTED or FAILED). onProgress({ phase, done, total }) reports sending.
 */
export async function checkFile(kind, file, { runDetection = true, batchId = null, mode = null, onProgress } = {}) {
  if (file.size > MAX_FILE_BYTES) throw userError(`${file.name} is larger than 20 MB. Split it into smaller files.`);
  const lines = splitLines(stripBom(await file.text()));
  if (!lines.length || !lines[0].trim()) throw userError(`${file.name} is empty, or its first line (the header) is blank.`);
  const [header, ...data] = lines;
  while (data.length && !data[data.length - 1].trim()) data.pop();
  if (!data.length) throw userError(`${file.name} has a header but no rows.`);
  const chunks = chunkLines(data, 2, CHUNK_BYTES);

  const input = { kind, fileName: file.name, header, totalChunks: chunks.length, runDetection, checkOnly: true, ...(batchId ? { batchId } : {}), ...(mode ? { mode } : {}) };
  let started = await invoke('startImport', input);
  if (started.needsSetup) {
    onProgress?.({ phase: 'setup' });
    await waitForSetup();
    started = await invoke('startImport', input);
  }
  if (started.error) throw userError(`${file.name}: ${started.error}`);

  for (const [seq, c] of chunks.entries()) {
    onProgress?.({ phase: 'sending', done: seq, total: chunks.length });
    const r = await invoke('importChunk', { importId: started.importId, seq, firstLine: c.firstLine, text: c.text });
    if (r.error) throw userError(`Sending part ${seq + 1} of ${chunks.length}: ${r.error}`);
  }
  onProgress?.({ phase: 'checking' });
  return poll(started.importId, CHECK_DONE);
}

/** Writes a checked import and waits until it is written. */
export async function confirmChecked(importId, onRow) {
  const r = await invoke('confirmImport', { importId });
  if (r.error) throw userError(r.error);
  return poll(importId, WRITE_DONE, onRow);
}

export async function cancelChecked(importId) {
  try {
    await invoke('cancelImport', { importId });
  } catch (e) {
    // the staged chunks are also removed by the next cleanup; nothing was written
  }
}

/** What a check found, from the CHECKED message ({ rows, stations, newStations }) or the errors. */
export function checkSummary(row) {
  if (row.status === 'CHECKED') {
    let m = {};
    try { m = JSON.parse(row.message ?? '{}'); } catch (e) { m = {}; }
    return { good: Number(m.rows ?? row.rows_to_write ?? 0), stations: m.stations ?? null, newStations: m.newStations ?? 0, deactivate: m.deactivate ?? null, bad: 0, errors: [] };
  }
  const errors = row.errors ?? [];
  const badLines = new Set(errors.filter((e) => e.line).map((e) => e.line)).size;
  const total = Number(row.rows_total ?? 0);
  const allKept = Number(row.error_count ?? errors.length) <= errors.length;
  return {
    good: allKept && badLines ? Math.max(0, total - badLines) : null,
    stations: null, newStations: 0,
    bad: badLines || Number(row.error_count ?? errors.length),
    errors, fileProblem: errors.length > 0 && !badLines, message: row.message,
  };
}
