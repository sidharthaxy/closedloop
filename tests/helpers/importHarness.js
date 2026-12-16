// Test harness shared by the import and detection tests: an in-memory stand-in for the SQL query
// modules, and importFile(), which does what the Data tab, the resolver and the queue do.

import { expect } from 'vitest';
import { chunkLines, splitLines, stripBom } from '../../src/engine/csv.js';
import { acceptChunk, importChunkJob, startImport, MAX_EVENT_BYTES } from '../../src/jobs/importCsv.js';

export const TODAY = '2026-12-12';
export const BROWSER_CHUNK_BYTES = 64_000; // what the Data tab uses

export function fakeDb() {
  const t = {
    imports: new Map(), chunks: new Map(), lines: [], stations: [],
    production: new Map(), defects: new Map(), roster: new Map(), training: new Map(),
  };
  const pk = (...a) => a.join('|');
  const db = {
    t,
    writes: 0,
    async createImport({ id, kind, fileName, header, totalChunks, createdBy, runDetection = true, batchId = null, status = 'RECEIVING', checkOnly = false, demo = false, mode = null }) {
      t.imports.set(id, {
        mode,
        demo: demo ? 1 : 0,
        id, kind, file_name: fileName, header, status, batch_id: batchId ?? id, total_chunks: totalChunks, chunks_received: 0,
        rows_total: 0, rows_to_write: 0, rows_written: 0, error_count: 0, errors_json: null, message: null, created_by: createdBy, run_detection: runDetection ? 1 : 0, check_only: checkOnly ? 1 : 0, found: null,
      });
    },
    async updateImport(id, fields) { Object.assign(t.imports.get(id), fields); },
    async getImport(id) { const r = t.imports.get(id); return r ? { ...r } : null; },
    async putChunk(importId, seq, firstLine, body) { t.chunks.set(pk(importId, seq), { importId, seq, firstLine, body }); },
    async countChunks(importId) { return [...t.chunks.values()].filter((c) => c.importId === importId).length; },
    async loadChunks(importId) {
      return [...t.chunks.values()].filter((c) => c.importId === importId).sort((a, b) => a.seq - b.seq);
    },
    async deleteChunks(importId) { for (const [k, c] of t.chunks) if (c.importId === importId) t.chunks.delete(k); },
    async loadLines() { return t.lines.map((l) => ({ ...l })); },
    async loadStations() { return t.stations.map((s) => ({ ...s })); },
    async insertLines(rows) { t.lines.push(...rows); },
    async insertStations(rows) { t.stations.push(...rows); },
    async loadProduction(ids, from, to) {
      return [...t.production.values()].filter((p) => ids.includes(p.stationId) && p.week >= from && p.week <= to);
    },
    async loadDefects(ids, from, to) {
      return [...t.defects.values()].filter((d) => ids.includes(d.stationId) && d.week >= from && d.week <= to);
    },
    async upsertProduction(rows, batchId = null, demo = false) {
      db.writes += 1;
      for (const r of rows) t.production.set(pk(r.stationId, r.week, r.shift), { stationId: r.stationId, week: r.week, shift: r.shift, parts: r.parts, defects: r.defects, batchId, demo });
    },
    async replaceDefects(keys, rows, batchId = null, demo = false) {
      db.writes += 1;
      for (const k of keys) {
        for (const [key, d] of t.defects) if (d.stationId === k.stationId && d.week === k.week && d.shift === k.shift) t.defects.delete(key);
      }
      for (const r of rows) t.defects.set(pk(r.stationId, r.week, r.shift, r.defectCode), { stationId: r.stationId, week: r.week, shift: r.shift, defectCode: r.defectCode, defects: r.defects, batchId, demo });
    },
    async loadRoster() { return [...t.roster.values()]; },
    async upsertRoster(rows, batchId = null, demo = false) {
      db.writes += 1;
      for (const r of rows) t.roster.set(pk(r.operator, r.stationId, r.shift), { operator: r.operator, stationId: r.stationId, shift: r.shift, active: r.active, batchId, demo, deactivatedBy: null });
    },
    async deactivateRoster(keys, batchId) {
      for (const k of keys) {
        const r = t.roster.get(pk(k.operator, k.stationId, k.shift));
        if (r && r.active && !r.demo) Object.assign(r, { active: false, deactivatedBy: batchId });
      }
    },
    async reactivateRoster(batchId) {
      let n = 0;
      for (const r of t.roster.values()) if (r.deactivatedBy === batchId) { Object.assign(r, { active: true, deactivatedBy: null }); n += 1; }
      return n;
    },
    async loadTraining() { return [...t.training.values()]; },
    async upsertTraining(rows, batchId = null, demo = false) {
      db.writes += 1;
      for (const r of rows) t.training.set(pk(r.operator, r.sop, r.version), { operator: r.operator, sop: r.sop, version: r.version, completedOn: r.completedOn, batchId, demo });
    },
  };
  return db;
}

/** Does what the Data tab and resolver do, then runs the queued events (in a shuffled order). */
export async function importFile(db, kind, csvText, { order = 'shuffled', runDetection, hooks, batchId, checkOnly, mode } = {}) {
  const lines = splitLines(stripBom(csvText));
  const [header, ...data] = lines;
  const chunks = chunkLines(data, 2, BROWSER_CHUNK_BYTES);
  const started = await startImport({ kind, fileName: `${kind}.csv`, header, totalChunks: chunks.length, runDetection, batchId, checkOnly, mode }, 'acc-1', db);
  expect(started.error).toBeUndefined();
  const events = [];
  for (const [seq, c] of chunks.entries()) {
    const r = await acceptChunk({ importId: started.importId, seq, firstLine: c.firstLine, text: c.text }, db);
    expect(r.error).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(r.event))).toBeLessThanOrEqual(MAX_EVENT_BYTES);
    events.push(r.event);
  }
  if (order === 'shuffled') events.reverse();
  for (const e of events) await importChunkJob(e, db, TODAY, hooks);
  const row = await db.getImport(started.importId);
  return { ...row, chunks: chunks.length, errors: row.errors_json ? JSON.parse(row.errors_json) : [] };
}


/**
 * Adds the detection queries (src/db/detectionQueries.js) to a fakeDb, on the same tables, so a test
 * can import files and then run detection on what was imported.
 */
export function withDetection(db) {
  const t = db.t;
  t.capas = [];
  t.signals = new Map();
  const fail = {}; // fail.insertCapa = n: the next n calls throw
  const maybeFail = (name) => {
    if (fail[name] > 0) {
      fail[name] -= 1;
      throw new Error(`${name} failed (test)`);
    }
  };
  Object.assign(db, {
    fail,
    async loadStations() { return t.stations.map((s) => ({ ...s, scannedThrough: s.scannedThrough ?? null })); },
    async setScannedThrough(id, week) { t.stations.find((s) => s.id === id).scannedThrough = week; },
    async rewindScannedThrough(id, week) {
      const s = t.stations.find((x) => x.id === id);
      if (!s.scannedThrough || s.scannedThrough > week) s.scannedThrough = week;
    },
    async latestWeek(asOf) {
      let w = null;
      for (const p of t.production.values()) if ((!asOf || p.week <= asOf) && (!w || p.week > w)) w = p.week;
      return w;
    },
    async getCapa(key) { const c = t.capas.find((x) => x.issueKey === key); return c ? { ...c } : null; },
    async updateCapa(key, fields) {
      const c = t.capas.find((x) => x.issueKey === key);
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) c[k] = v;
    },
    async loadSignalsForStations(ids) { return [...t.signals.values()].filter((s) => ids.includes(s.stationId)).map((s) => JSON.parse(JSON.stringify(s))); },
    async loadProduction(ids, from, to) {
      return [...t.production.values()].filter((p) => ids.includes(p.stationId) && p.week >= from && (!to || p.week <= to)).map((p) => ({ ...p }));
    },
    async loadDefects(ids, from, to) {
      return [...t.defects.values()].filter((d) => ids.includes(d.stationId) && d.week >= from && (!to || d.week <= to)).map((d) => ({ ...d }));
    },
    async loadCapas() { return t.capas.map((c) => ({ ...c })); },
    async insertCapa(c) {
      maybeFail('insertCapa');
      if (t.capas.some((x) => x.issueKey === c.issueKey)) throw new Error(`duplicate CAPA ${c.issueKey}`);
      t.capas.push({ effectiveDate: null, reopenCount: 0, lastReopenOn: null, eReason: null, outcome: null, closedOn: null, escalated: false, batchId: null, ...c });
    },
    async updateCapaSpike(key, fields) { Object.assign(t.capas.find((c) => c.issueKey === key), fields); },
    async setCapaStage(key, stage) { t.capas.find((c) => c.issueKey === key).stage = stage; },
    async existingSignalIds(ids) {
      for (const id of ids) if (t.signals.get(id)?.status === 'DISMISSED') t.signals.delete(id);
      return new Set(ids.filter((id) => t.signals.has(id)));
    },
    async insertSignal(s) { if (!t.signals.has(s.id)) t.signals.set(s.id, JSON.parse(JSON.stringify(s))); },
    async updateSignal(id, { status, capaKey }) { Object.assign(t.signals.get(id), { status, capaKey }); },
    async deleteSignal(id) { t.signals.delete(id); },
    async setImportFound(id, found) { t.imports.get(id).found = found; },
    async correctionsOfBatch(importId) {
      const batch = t.imports.get(importId)?.batch_id;
      return [...t.imports.values()]
        .filter((i) => i.batch_id === batch && i.status === 'DONE' && i.corrected_json)
        .flatMap((i) => JSON.parse(i.corrected_json).map((c) => ({ ...c, fileName: i.file_name })));
    },
    async setBatchFound(batchId, found) {
      for (const i of t.imports.values()) {
        if (i.batch_id === batchId && !i.found && i.status === 'DONE' && i.kind === 'defects') i.found = found;
      }
    },
    async markPendingImportsChecked(before, text = 'Checked') {
      let n = 0;
      for (const i of t.imports.values()) {
        if (!i.found && i.status === 'DONE' && ['line', 'defects'].includes(i.kind) && Number(i.run_detection) === 1 && String(i.updated_at ?? i.created_at ?? '') < String(before)) { i.found = text; n += 1; }
      }
      return n;
    },
    async loadOpeningSignals() { return [...t.signals.values()].filter((s) => s.status === 'OPENING').map((s) => JSON.parse(JSON.stringify(s))); },
  });
  return db;
}

/** An in-memory Jira for CAPA issues (src/jira/capa.js). */
export function fakeCapaJira() {
  const jira = {
    issues: new Map(),
    comments: [],
    next: 1,
    failCreate: 0,
    async createIssue({ projectKey, issueTypeId, summary, description, property }) {
      if (jira.failCreate > 0) {
        jira.failCreate -= 1;
        throw new Error('Jira create failed (test)');
      }
      const key = `${projectKey}-${jira.next++}`;
      jira.issues.set(key, { key, issueTypeId, summary, description, property, created: Date.now() });
      return { id: String(jira.next + 10000), key };
    },
    async addComment(key, body) {
      if (!jira.issues.has(key)) return false;
      jira.comments.push({ key, body });
      return true;
    },
    async issueExists(key) { return jira.issues.has(key); },
    deleted: [],
    refuseDelete: new Set(),
    async deleteIssue(key) {
      if (jira.refuseDelete.has(key)) throw new Error('Jira 403: You do not have permission to delete issues in this project.');
      if (!jira.issues.has(key)) return 'missing';
      jira.issues.delete(key);
      jira.deleted.push(key);
      return 'deleted';
    },
    // Status categories: new (To Do), indeterminate (In Progress), done.
    async transitionToCategory(key, category, fallback = null) {
      const i = jira.issues.get(key);
      if (!i) return 'missing';
      if ((i.category ?? 'new') === category) return 'already';
      i.category = category ?? fallback;
      (jira.transitions ??= []).push({ key, category });
      return 'moved';
    },
    async mergeProperty(key, fields) {
      const i = jira.issues.get(key);
      if (i) i.property = { ...(i.property ?? {}), ...fields };
    },
    async findIssueForSignal(projectKey, id) {
      const hit = [...jira.issues.values()].find((i) => i.key.startsWith(`${projectKey}-`) && i.property?.detection?.signalId === id);
      return hit ? { id: '1', key: hit.key } : null;
    },
  };
  return jira;
}

/** Adds the verification queries (src/db/verificationQueries.js) to a withDetection fakeDb. */
export function withVerification(db) {
  const t = db.t;
  t.sopChanges = [];
  t.verdicts = new Map();
  Object.assign(db, {
    async approvedSopChanges() { return t.sopChanges.filter((c) => c.status === 'APPROVED' && c.publishedOn).map((c) => ({ ...c })); },
    async insertApprovedSopChange(c) { t.sopChanges.push({ ...c, status: 'APPROVED' }); },
    async activeOperators(stationId, shift) {
      return [...t.roster.values()].filter((r) => r.stationId === stationId && r.shift === shift && r.active).map((r) => r.operator);
    },
    async trainingFor(sop, asOf) {
      return [...t.training.values()].filter((r) => r.sop === sop && r.completedOn <= asOf)
        .map((r) => ({ operatorId: r.operator, sopCode: r.sop, version: r.version, completedOn: r.completedOn }));
    },
    async doneCheckpoints(key, effective) {
      return [...t.verdicts.values()].filter((v) => v.capaKey === key && v.effectiveDate === effective).map((v) => v.checkpoint);
    },
    async insertVerdict(v) {
      const id = `${v.capaKey}|${v.effectiveDate}|${v.checkpoint}`;
      if (!t.verdicts.has(id)) t.verdicts.set(id, JSON.parse(JSON.stringify(v)));
    },
  });
  return db;
}

/** Adds the undo queries (src/db/undoQueries.js). */
export function withUndo(db) {
  const t = db.t;
  const tables = () => ({ production_weekly: t.production, defects_weekly: t.defects, roster: t.roster, sop_training: t.training });
  Object.assign(db, {
    async importsOfBatch(batchId) {
      return [...t.imports.values()].filter((i) => i.batch_id === batchId).map((i) => ({ id: i.id, kind: i.kind, fileName: i.file_name, status: i.status, batchId: i.batch_id ?? null }));
    },
    async batchStationIds(batchId) {
      const ids = new Set();
      for (const m of [t.production, t.defects, t.roster]) for (const r of m.values()) if (r.batchId === batchId) ids.add(r.stationId);
      return [...ids];
    },
    async deleteBatchRows(batchId) {
      const out = {};
      for (const [name, m] of Object.entries(tables())) {
        out[name] = 0;
        for (const [k, r] of m) if (r.batchId === batchId) { m.delete(k); out[name] += 1; }
      }
      const before = (t.sopChanges ?? []).length;
      t.sopChanges = (t.sopChanges ?? []).filter((c) => c.batchId !== batchId);
      out.sop_changes = before - t.sopChanges.length;
      return out;
    },
    async deleteOrphanDefects(ids) {
      let n = 0;
      for (const [k, d] of t.defects) {
        if (!ids.includes(d.stationId)) continue;
        const has = [...t.production.values()].some((p) => p.stationId === d.stationId && p.week === d.week && p.shift === d.shift);
        if (!has) { t.defects.delete(k); n += 1; }
      }
      return n;
    },
    async latestWeeks(ids) {
      const out = new Map(ids.map((id) => [id, null]));
      for (const p of t.production.values()) if (ids.includes(p.stationId) && (!out.get(p.stationId) || p.week > out.get(p.stationId))) out.set(p.stationId, p.week);
      return out;
    },
    async emptyStations(ids) {
      return ids.filter((id) => ![t.production, t.defects, t.roster].some((m) => [...m.values()].some((r) => r.stationId === id)));
    },
    async deleteStations(ids) {
      for (const [k, s] of t.signals) if (ids.includes(s.stationId)) t.signals.delete(k);
      const before = t.stations.length;
      t.stations = t.stations.filter((s) => !ids.includes(s.id));
      const lb = t.lines.length;
      t.lines = t.lines.filter((l) => t.stations.some((s) => s.lineId === l.id));
      return { stations: before - t.stations.length, lines: lb - t.lines.length };
    },
    async markBatchUndone(batchId, message) {
      for (const i of t.imports.values()) if (i.batch_id === batchId) Object.assign(i, { status: 'UNDONE', message });
    },
    async setBatchStatus(batchId, status) {
      for (const i of t.imports.values()) if (i.batch_id === batchId) i.status = status;
    },
  });
  return db;
}
