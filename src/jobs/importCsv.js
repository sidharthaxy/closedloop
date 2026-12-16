// CSV import: Data tab -> resolver -> job queue -> Forge SQL.
//
// 1. startImport (resolver): checks the kind and header, creates an `imports` row (RECEIVING).
// 2. The browser cuts the data lines into chunks (src/engine/csv.js chunkLines) and sends each one
//    through acceptChunk (resolver), which pushes it onto the queue as one event of at most
//    MAX_EVENT_BYTES. (A queue event for a consumer with a timeout over 55 s may be at most 100 KB.)
// 3. importChunkJob (queue consumer) stages each chunk in import_chunks. The consumer that stores
//    the last chunk validates the whole file and, only if there is no error at all, writes it.
//    Import events share the queue's 'db' concurrency key with setup, so one runs at a time.
// 4. The Data tab polls the imports row: status, counts, and the error list.
//
// "Check files" (checkOnly) stops after step 3's checks: the import is CHECKED, its chunks stay
// staged, and nothing is written until confirmImport (resolver) queues importFinishJob. A defects
// file checked together with new line data is checked against that line file's staged rows.
//
// A file is imported whole or not at all. Every row is compared with what is stored first, so
// re-importing the same file writes nothing and reports every row as unchanged.

import { userMessage } from '../lib/plainError.js';
import { randomUUID } from 'node:crypto';
import * as sqlDb from '../db/importQueries.js';
import {
  FORMATS, MAX_ROWS, ROSTER_MODES, checkRows, parseChunk, planWrite, readHeaderLine, rosterToDeactivate, shiftKey, sortErrors, correctedWeeks,
} from '../engine/importFormats.js';

export const MAX_EVENT_BYTES = 90_000; // queue limit is 100 KB per event; the browser aims for 64 KB
export const MAX_CHUNKS = 2_000;
export const MAX_ERRORS_STORED = 500;
export const TERMINAL = new Set(['DONE', 'REJECTED', 'FAILED', 'CANCELLED']);
/** States the Data tab stops polling at. */
export const SETTLED = new Set([...TERMINAL, 'CHECKED']);
const MAX_RETRIES = 3;
const WRITE_SLICE = 500;

const todayUtc = () => new Date().toISOString().slice(0, 10);
const isTrue = (v) => v === true || Number(v) === 1;
const fmt = (n) => Number(n).toLocaleString('en-US');

// ---------- resolver side ----------

/** Checks a new import and creates its row. Returns { importId } or { error }. */
export async function startImport({ kind, fileName, header, totalChunks, runDetection, batchId, checkOnly, mode }, accountId, db = sqlDb) {
  if (!FORMATS[kind]) return { error: `Unknown import type "${kind}".` };
  if (mode !== undefined && mode !== null && !(kind === 'roster' && Object.values(ROSTER_MODES).includes(mode))) {
    return { error: 'Only a roster import can choose "Add or update" or "Replace roster".' };
  }
  const chunks = Number(totalChunks);
  if (!Number.isInteger(chunks) || chunks < 1) return { error: 'The file has no data rows.' };
  if (chunks > MAX_CHUNKS) return { error: 'The file is too large; split it into smaller files.' };
  const h = readHeaderLine(kind, typeof header === 'string' ? header : '');
  if (h.errors.length) return { error: `Header: ${h.errors.join('; ')}.` };
  // A defects file sent with line data joins the line import's batch, so one "Undo import" removes both.
  let batch = null;
  if (batchId !== undefined && batchId !== null) {
    const lineImp = await db.getImport(String(batchId));
    if (!lineImp || lineImp.kind !== 'line' || kind !== 'defects') return { error: 'A defects file can only join the batch of a line data import.' };
    batch = lineImp.batch_id ?? lineImp.id;
  }
  const importId = randomUUID();
  await db.createImport({
    batchId: batch,
    id: importId,
    kind,
    fileName: String(fileName ?? '').slice(0, 255),
    header,
    totalChunks: chunks,
    createdBy: accountId ?? null,
    // Line data sent together with its defects file sets this to false: detection then runs after
    // the defects file, so the CAPA is keyed by the right defect code, not QC_FAIL.
    runDetection: runDetection !== false,
    checkOnly: checkOnly === true,
    mode: kind === 'roster' ? (mode ?? ROSTER_MODES.ADD) : null,
  });
  return { importId, ignoredColumns: h.ignored };
}

/** Checks one chunk sent by the browser. Returns { event } to push, or { error }. */
export async function acceptChunk({ importId, seq, firstLine, text }, db = sqlDb) {
  const imp = await db.getImport(String(importId ?? ''));
  if (!imp) return { error: 'Unknown import.' };
  if (imp.status !== 'RECEIVING') return { error: `This import is already ${imp.status.toLowerCase()}.` };
  if (!Number.isInteger(seq) || seq < 0 || seq >= Number(imp.total_chunks)) return { error: 'Chunk number out of range.' };
  if (!Number.isInteger(firstLine) || firstLine < 2) return { error: 'Bad first line number.' };
  if (typeof text !== 'string') return { error: 'Chunk text missing.' };
  const body = { type: 'importChunk', importId: imp.id, seq, firstLine, text };
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_EVENT_BYTES) return { error: 'Chunk too large.' };
  return { event: body };
}

/**
 * "Import N rows" after "Check files": the checked import is checked again and written by
 * importFinishJob. Returns { event } to push, or { error }.
 */
export async function confirmImport({ importId }, db = sqlDb) {
  const imp = await db.getImport(String(importId ?? ''));
  if (!imp) return { error: 'Unknown import.' };
  if (imp.status !== 'CHECKED') return { error: `This import is ${String(imp.status).toLowerCase()}, not waiting for confirmation.` };
  await db.updateImport(imp.id, { status: 'QUEUED', check_only: 0, message: null });
  return { event: { type: 'importFinish', importId: imp.id } };
}

/** "Choose a corrected file": drops a checked import and its staged chunks. */
export async function cancelImport({ importId }, db = sqlDb) {
  const imp = await db.getImport(String(importId ?? ''));
  if (!imp) return { error: 'Unknown import.' };
  if (TERMINAL.has(imp.status)) return { cancelled: false };
  if (!['CHECKED', 'RECEIVING'].includes(imp.status)) return { error: 'This import is already being written.' };
  await db.updateImport(imp.id, { status: 'CANCELLED', message: 'Cancelled before anything was written.' });
  await db.deleteChunks(imp.id);
  return { cancelled: true };
}

// ---------- queue consumer ----------

/** Kinds whose data detection reads. */
export const DETECTION_KINDS = new Set(['line', 'defects']);

/**
 * Queue consumer for one chunk event. hooks.onDone(imp) runs after a successful import (the job
 * runner uses it to queue detection after line data or defects).
 */
export async function importChunkJob({ importId, seq, firstLine, text, retryCount = 0 }, db = sqlDb, today = todayUtc(), hooks = {}) {
  const imp = await db.getImport(importId);
  if (!imp) {
    console.warn(`[import] ${importId}: no such import, chunk ${seq} dropped`);
    return;
  }
  if (SETTLED.has(imp.status)) return; // a retried or late event after the import finished or was checked
  try {
    if (imp.status === 'RECEIVING') {
      await db.putChunk(importId, seq, firstLine, text);
      const received = await db.countChunks(importId);
      await db.updateImport(importId, { chunks_received: received });
      if (received < Number(imp.total_chunks)) return;
    }
    const done = await finishImport(imp, db, today);
    if (done && hooks.onDone) {
      // The import is written; a failure to queue the follow-up must not mark it as failed.
      try {
        await hooks.onDone(imp);
      } catch (e) {
        console.error(`[import] ${importId}: follow-up after the import failed: ${e?.message ?? e}`);
      }
    }
  } catch (e) {
    // Forge SQL errors carry the database's own message in context.debug.
    const detail = e?.context?.debug?.message;
    console.error(`[import] ${importId}: ${e?.message ?? e}${detail ? ` (${detail})` : ''} (attempt ${retryCount + 1})`);
    const message = `Import stopped: ${userMessage(e, 'saving the rows').replace(/\.$/, '')}`;
    if (retryCount >= MAX_RETRIES) {
      await db.updateImport(importId, { status: 'FAILED', message: `${message}. Nothing more will be written; import the file again.` });
      await db.deleteChunks(importId);
      return;
    }
    await db.updateImport(importId, { message: `${message}. Retrying…` });
    throw e; // the queue retries the event
  }
}

/** Queue consumer: writes a confirmed import (checked again first: the data may have changed). */
export async function importFinishJob({ importId, retryCount = 0 }, db = sqlDb, today = todayUtc(), hooks = {}) {
  const imp = await db.getImport(importId);
  if (!imp || imp.status !== 'QUEUED') return;
  try {
    const done = await finishImport({ ...imp, check_only: 0 }, db, today);
    if (done && hooks.onDone) {
      try {
        await hooks.onDone(imp);
      } catch (e) {
        console.error(`[import] ${importId}: follow-up after the import failed: ${e?.message ?? e}`);
      }
    }
  } catch (e) {
    console.error(`[import] ${importId}: ${e?.message ?? e} (attempt ${retryCount + 1})`);
    const message = `Import stopped: ${userMessage(e, 'saving the rows').replace(/\.$/, '')}`;
    if (retryCount >= MAX_RETRIES) {
      await db.updateImport(importId, { status: 'FAILED', message: `${message}. Nothing more will be written; import the file again.` });
      await db.deleteChunks(importId);
      return;
    }
    await db.updateImport(importId, { status: 'QUEUED', message: `${message}. Retrying…` });
    throw e;
  }
}

/** Validates the whole staged file, then writes it if there is no error. Returns true if written. */
export async function finishImport(imp, db, today) {
  const { id, kind } = imp;
  await db.updateImport(id, { status: 'VALIDATING', message: null });

  const errors = [];
  const rows = [];
  let total = 0;
  const header = readHeaderLine(kind, imp.header);
  if (header.errors.length) {
    errors.push(...header.errors.map((m) => ({ line: 1, column: '', value: '', message: `Header: ${m}` })));
  } else {
    for (const chunk of await db.loadChunks(id)) {
      const r = parseChunk(kind, header.index, chunk.firstLine, chunk.body, today);
      for (const row of r.rows) rows.push(row);
      for (const err of r.errors) errors.push(err);
      total += r.count;
    }
  }
  await db.updateImport(id, { rows_total: total });
  if (!header.errors.length && total === 0) errors.push({ line: 0, column: '', value: '', message: 'The file has no data rows.' });
  if (total > MAX_ROWS) {
    errors.push({ line: 0, column: '', value: '', message: `The file has ${fmt(total)} rows; the limit is ${fmt(MAX_ROWS)}. Split it into smaller files.` });
  }

  // Cross-row and stored-data checks run on the rows that parsed, so one pass reports every problem.
  const state = await loadState(kind, rows, db, await pairedLineRows(imp, db, today));
  if (total <= MAX_ROWS) errors.push(...checkRows(kind, rows, state.ctx));

  if (errors.length) {
    const sorted = sortErrors(errors);
    const badLines = new Set(sorted.filter((e) => e.line > 1).map((e) => e.line)).size;
    const message = `${fmt(sorted.length)} problem${sorted.length === 1 ? '' : 's'}`
      + (badLines ? ` on ${fmt(badLines)} line${badLines === 1 ? '' : 's'}` : '')
      + '. Nothing was imported; fix the file and import it again.';
    await db.updateImport(id, {
      status: 'REJECTED',
      error_count: sorted.length,
      errors_json: JSON.stringify(sorted.slice(0, MAX_ERRORS_STORED)),
      message,
    });
    await db.deleteChunks(id);
    console.log(`[import] ${id} ${kind}: rejected, ${sorted.length} errors in ${total} rows`);
    return false;
  }

  const plan = planWrite(kind, rows, state.existing, state.unbatched);
  const batchId = imp.batch_id ?? id;
  const deactivate = kind === 'roster' && imp.mode === ROSTER_MODES.REPLACE
    ? rosterToDeactivate(rows, state.roster ?? [], state.codeOf ?? new Map()) : [];
  if (isTrue(imp.check_only)) {
    // "Check files": report what the import would do and keep the chunks for confirmImport.
    const codes = new Set(rows.map((r) => r.station).filter(Boolean));
    const newStations = [...codes].filter((c) => !state.byCode.has(c)).length;
    const c = plan.counts;
    await db.updateImport(id, {
      status: 'CHECKED',
      rows_to_write: plan.write.length,
      rows_new: c.new,
      rows_changed: c.changed,
      rows_unchanged: c.unchanged,
      rows_removed: c.removed,
      stations_created: newStations,
      message: JSON.stringify({ rows: total, stations: codes.size, newStations, ...(imp.mode === ROSTER_MODES.REPLACE ? { deactivate: deactivate.length } : {}) }),
    });
    console.log(`[import] ${id} ${kind}: checked, ${total} rows, nothing written`);
    return false;
  }
  await db.updateImport(id, { status: 'WRITING', rows_to_write: plan.write.length });
  const stationsCreated = await writePlan(kind, plan, state, db, { batchId, demo: isTrue(imp.demo) }, async (written) => {
    await db.updateImport(id, { rows_written: written });
  });

  if (deactivate.length) await db.deactivateRoster(deactivate, batchId);
  const corrected = kind === 'line' || kind === 'defects' ? correctedWeeks(kind, rows, state.existing) : [];

  const c = plan.counts;
  const parts = [`${fmt(c.new)} new`, `${fmt(c.changed)} changed`, `${fmt(c.unchanged)} unchanged`];
  if (kind === 'defects' && c.removed) parts.push(`${fmt(c.removed)} old defect code rows removed`);
  if (c.claimed) parts.push(`${fmt(c.claimed)} older rows added to this batch`);
  let message = `${fmt(total)} rows checked: ${parts.join(', ')}.`;
  if (stationsCreated) message += ` ${fmt(stationsCreated)} new station${stationsCreated === 1 ? '' : 's'} created.`;
  if (imp.mode === ROSTER_MODES.REPLACE) {
    message += ` Replace roster: ${fmt(deactivate.length)} operator${deactivate.length === 1 ? '' : 's'} not in the file marked inactive (kept for history).`;
  }
  await db.updateImport(id, {
    status: 'DONE',
    rows_written: plan.write.length,
    rows_new: c.new,
    rows_changed: c.changed,
    rows_unchanged: c.unchanged,
    rows_removed: c.removed,
    stations_created: stationsCreated,
    message,
    ...(corrected.length ? { corrected_json: JSON.stringify(corrected.slice(0, 2000)) } : {}),
  });
  await db.deleteChunks(id);
  console.log(`[import] ${id} ${kind}: done, ${message}`);
  return true;
}

/** Loads what the checks and the write plan need: { ctx, existing, byCode }. */
/**
 * A defects file checked with line data that is not written yet (the line import is CHECKED):
 * the line file's staged rows, so the defects are checked against the parts it will add.
 */
async function pairedLineRows(imp, db, today) {
  if (imp.kind !== 'defects' || !imp.batch_id || imp.batch_id === imp.id) return [];
  const line = await db.getImport(imp.batch_id);
  if (!line || line.status !== 'CHECKED') return [];
  const header = readHeaderLine('line', line.header);
  if (header.errors.length) return [];
  const out = [];
  for (const chunk of await db.loadChunks(line.id)) out.push(...parseChunk('line', header.index, chunk.firstLine, chunk.body, today).rows);
  return out;
}

async function loadState(kind, rows, db, pendingLine = []) {
  const stations = await db.loadStations();
  const byCode = new Map(stations.map((s) => [s.code, s]));
  const codeOf = new Map(stations.map((s) => [s.id, s.code]));
  const stationSet = new Set(byCode.keys());

  const weekRange = () => {
    let from = '9999-12-31';
    let to = '0000-01-01';
    for (const r of rows) {
      if (r.week < from) from = r.week;
      if (r.week > to) to = r.week;
    }
    return [from, to];
  };
  const knownIds = () => [...new Set(rows.map((r) => byCode.get(r.station)?.id).filter(Boolean))];

  if (kind === 'line' || kind === 'defects') {
    const ids = knownIds();
    const [from, to] = weekRange();
    const production = ids.length ? await db.loadProduction(ids, from, to) : [];
    const defects = ids.length ? await db.loadDefects(ids, from, to) : [];
    const key = (x) => shiftKey(codeOf.get(x.stationId), x.week, x.shift);
    const prodMap = new Map(production.map((p) => [key(p), { parts: p.parts, defects: p.defects }]));
    if (kind === 'line') {
      const codedSums = new Map();
      for (const d of defects) codedSums.set(key(d), (codedSums.get(key(d)) ?? 0) + d.defects);
      const unbatched = new Set(production.filter((p) => !p.batchId).map(key));
      return { ctx: { codedSums }, existing: prodMap, byCode, unbatched };
    }
    const existing = new Map();
    for (const d of defects) {
      if (!existing.has(key(d))) existing.set(key(d), new Map());
      existing.get(key(d)).set(d.defectCode, d.defects);
    }
    const unbatched = new Set(defects.filter((d) => !d.batchId).map(key));
    // Line data checked in the same "Check files" but not written yet counts as stored here.
    for (const r of pendingLine) {
      stationSet.add(r.station);
      prodMap.set(shiftKey(r.station, r.week, r.shift), { parts: r.parts, defects: r.defects });
    }
    return { ctx: { stations: stationSet, production: prodMap }, existing, byCode, unbatched };
  }
  if (kind === 'roster') {
    const roster = await db.loadRoster();
    const rk = (r) => `${r.operator}|${codeOf.get(r.stationId)}|${r.shift}`;
    const existing = new Map(roster.map((r) => [rk(r), r.active]));
    return { ctx: { stations: stationSet }, existing, byCode, unbatched: new Set(roster.filter((r) => !r.batchId).map(rk)), roster, codeOf };
  }
  if (kind === 'training') {
    const operators = new Set((await db.loadRoster()).map((r) => r.operator));
    const training = await db.loadTraining();
    const tk = (t) => `${t.operator}|${t.sop}|${t.version}`;
    const existing = new Map(training.map((t) => [tk(t), t.completedOn]));
    return { ctx: { operators }, existing, byCode, unbatched: new Set(training.filter((t) => !t.batchId).map(tk)) };
  }
  throw new Error(`Unknown import kind: ${kind}`);
}

/**
 * Writes the plan in slices, reporting progress. Returns the number of stations created.
 * tag: { batchId, demo }. A demo-factory import tags every row, line and station it writes demo.
 */
async function writePlan(kind, plan, state, db, { batchId, demo }, progress) {
  const { byCode } = state;
  let created = 0;

  if (kind === 'line') {
    // Create the lines and stations named in the file that do not exist yet.
    const newCodes = [...new Set(plan.write.map((r) => r.station))].filter((c) => !byCode.has(c));
    if (newCodes.length) {
      const lines = new Map((await db.loadLines()).filter((l) => l.code).map((l) => [l.code, l.id]));
      const lineOf = new Map(plan.write.map((r) => [r.station, r.lineCode]));
      const newLines = [...new Set(newCodes.map((c) => lineOf.get(c)))].filter((l) => !lines.has(l))
        .map((code) => ({ id: randomUUID(), code, name: `Line ${code.slice(1)}`, demo }));
      if (newLines.length) await db.insertLines(newLines);
      for (const l of newLines) lines.set(l.code, l.id);
      const newStations = newCodes.map((code) => ({ id: randomUUID(), lineId: lines.get(lineOf.get(code)), code, demo, batchId }));
      await db.insertStations(newStations);
      // Re-read so ids are the stored ones even if a station appeared meanwhile.
      for (const s of await db.loadStations()) byCode.set(s.code, s);
      created = newStations.length;
    }
  }

  const idOf = (code) => {
    const s = byCode.get(code);
    if (!s) throw new Error(`station ${code} is missing after the checks`);
    return s.id;
  };

  let written = 0;
  if (kind === 'defects') {
    const byKey = new Map();
    for (const r of plan.write) {
      const k = shiftKey(r.station, r.week, r.shift);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    for (let i = 0; i < plan.replaceKeys.length; i += 200) {
      const keys = plan.replaceKeys.slice(i, i + 200);
      const keyRows = keys.map((k) => {
        const [station, week, shift] = k.split('|');
        return { stationId: idOf(station), week, shift };
      });
      const rows = keys.flatMap((k) => byKey.get(k) ?? []).map((r) => ({ ...r, stationId: idOf(r.station) }));
      await db.replaceDefects(keyRows, rows, batchId, demo);
      written += rows.length;
      await progress(written);
    }
    return created;
  }

  for (let i = 0; i < plan.write.length; i += WRITE_SLICE) {
    const slice = plan.write.slice(i, i + WRITE_SLICE);
    if (kind === 'line') await db.upsertProduction(slice.map((r) => ({ ...r, stationId: idOf(r.station) })), batchId, demo);
    else if (kind === 'roster') await db.upsertRoster(slice.map((r) => ({ ...r, stationId: idOf(r.station) })), batchId, demo);
    else if (kind === 'training') await db.upsertTraining(slice, batchId, demo);
    written += slice.length;
    await progress(written);
  }
  return created;
}
