// Audit packs (M9): the record of each closure, and its Confluence page.
//
// recordFixedClosure / a manager close (src/capa/close.js) add a row to audit_packs (status PENDING).
// The page is written as a user, wherever a user is present: the Demo tab while it waits for a
// verification run, the CAPA panel and the Scorecard tab call writePendingAuditPacks, which claims
// a few pending packs (so two people never write one twice), builds each page from SQL and creates
// it under "Audit packs" in the QMS space. A pack whose page exists already (a write that timed out
// after Confluence created it) is adopted by its title, never written twice.

import { userError, userMessage } from '../lib/plainError.js';
import * as sqlDb from '../db/auditQueries.js';
import { auditPackStorage, auditPackTitle } from '../confluence/auditPack.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { currentCause, latestVerdict } from '../engine/closeRule.js';

export const auditDeps = () => ({ db: sqlDb, confluence: sopClient, space: qmsSpace, now: () => Date.now() });

/** The closure row for a CAPA the day-90 verdict closed FIXED (called by verification, as the app). */
export async function recordFixedClosure(capa, { decidedOn, simulated }, { db = sqlDb } = {}) {
  const round = Number(capa.reopenCount ?? 0);
  const cause = currentCause(capa, await db.proposalsOf(capa.issueKey));
  await db.insertClosure({
    id: `fixed-${capa.issueKey}-${round}`, capaKey: capa.issueKey, round, basis: 'FIXED', decidedOn, decidedBy: null, reason: null,
    causeCategory: cause?.category ?? null, systemicCause: cause?.systemicCause ?? null, simulated, batchId: capa.batchId ?? null, demo: Boolean(capa.demo),
  });
}

/**
 * CAPAs closed FIXED with no closure recorded for that round: closes made before audit packs existed
 * (an install upgraded to M9). Records each one, dated by its FIXED verdict, so its pack gets written.
 * Idempotent: a closure id is fixed-KEY-round.
 */
export async function backfillFixedClosures({ db = sqlDb } = {}) {
  const [capas, closures] = await Promise.all([db.loadCapas(), db.allClosures()]);
  const have = new Set(closures.map((c) => `${c.capaKey}#${c.round}`));
  const added = [];
  for (const capa of capas.filter((c) => c.stage === 'CLOSED' && c.outcome === 'FIXED')) {
    if (have.has(`${capa.issueKey}#${Number(capa.reopenCount ?? 0)}`)) continue;
    const last = latestVerdict(await db.verdictsOf(capa.issueKey));
    if (last?.verdict !== 'FIXED') continue;
    await recordFixedClosure(capa, { decidedOn: last.asOf, simulated: Boolean(last.simulated) }, { db });
    added.push(capa.issueKey);
  }
  return added;
}

/** Everything one audit pack shows, from SQL. */
export async function auditPackData(closure, db = sqlDb) {
  const capa = await db.getCapa(closure.capaKey);
  if (!capa) throw userError(`${closure.capaKey} is no longer in ClosedLoop`);
  const [verdicts, changes, roster] = await Promise.all([db.verdictsOf(capa.issueKey), db.allSopChanges(), db.activeRosterByShift(capa.stationId)]);
  const mine = changes.filter((c) => c.capaKey === capa.issueKey && c.status === 'APPROVED' && c.newVersion);
  const shiftOps = new Set(roster.get(capa.shift) ?? []);
  const training = [];
  for (const c of mine) {
    const records = (await db.trainingOnVersion(c.sopCode, c.newVersion)).filter((r) => shiftOps.has(r.operatorId));
    training.push({ sopCode: c.sopCode, version: c.newVersion, shift: capa.shift, active: shiftOps.size, records });
  }
  return {
    capaKey: capa.issueKey, stationCode: capa.stationCode ?? capa.stationId, shift: capa.shift, defectCode: capa.defectCode,
    round: closure.round, basis: closure.basis, decidedOn: closure.decidedOn, decidedBy: closure.decidedBy, reason: closure.reason,
    simulated: closure.simulated || verdicts.some((v) => v.simulated),
    baseline: { start: capa.baselineStart, end: capa.baselineEnd, n: capa.n0, x: capa.x0 },
    spike: { start: capa.spikeStart, end: capa.spikeEnd, n: capa.spikeN, x: capa.spikeX },
    cause: closure.causeCategory ? { category: closure.causeCategory, systemicCause: closure.systemicCause, source: capa.rootCauseCategory === closure.causeCategory ? 'capa' : 'proposal' } : null,
    sopChanges: mine.map((c) => ({
      // base_version is the Confluence page revision the draft was made from (the stale check), not the
      // SOP's version label; each approved change raises the label by one.
      sopCode: c.sopCode, baseVersion: c.newVersion ? c.newVersion - 1 : null, newVersion: c.newVersion, stepNo: c.stepNo, before: c.beforeText, after: c.afterText,
      publishedOn: c.publishedOn, decidedBy: c.decidedBy, history: !c.decidedBy,
    })),
    training,
    verdicts,
  };
}

/** Builds and creates one pack's page (as the user who is present). Returns the updated row. */
export async function writeAuditPack(closure, space, deps) {
  const data = await auditPackData(closure, deps.db);
  const title = auditPackTitle(data);
  const found = await deps.confluence.findPageByTitle(space.spaceId, title);
  const page = found ?? await deps.confluence.createPage({ spaceId: space.spaceId, parentId: space.auditPacksPageId, title, storage: auditPackStorage(data) });
  await deps.db.setAuditPage(closure.id, { status: 'DONE', pageId: String(page.id), pageTitle: title });
  return { ...closure, status: 'DONE', pageId: String(page.id), pageTitle: title };
}

/**
 * Writes up to `limit` pending packs (newest first, so the CAPA that just closed gets its page first) within `budgetMs`. Returns { written: [keys],
 * failed: [{ key, message }], waiting } (waiting: packs still pending when it stopped).
 */
export async function writePendingAuditPacks({ limit = 3, budgetMs = 12_000 } = {}, deps = auditDeps()) {
  const started = deps.now();
  const out = { written: [], failed: [], waiting: 0 };
  const pending = await deps.db.pendingAuditPacks(limit + 1);
  if (!pending.length) return out;
  const space = await deps.space();
  if (!space?.spaceId || !space.auditPacksPageId) {
    return { ...out, waiting: pending.length, message: 'The "Audit packs" page is missing: run Setup to recreate it.' };
  }
  for (const pack of pending.slice(0, limit)) {
    if (deps.now() - started > budgetMs) break;
    if (!(await deps.db.claimAuditPack(pack.id))) continue;
    try {
      await writeAuditPack(pack, space, deps);
      out.written.push(pack.capaKey);
    } catch (e) {
      console.error(`[audit] ${pack.capaKey}: ${e.message}`);
      await deps.db.setAuditPage(pack.id, { status: 'FAILED', error: userMessage(e, 'writing the audit pack') });
      out.failed.push({ key: pack.capaKey, message: userMessage(e, 'writing the audit pack') });
    }
  }
  out.waiting = Math.max(0, pending.length - out.written.length - out.failed.length);
  return out;
}
