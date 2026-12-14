// draft-sop-change: saves a DRAFT change to one SOP step, for a person to approve or reject on the
// CAPA (M6). Rejected if any evidence id does not resolve to stored data. Never publishes: the SOP
// page in Confluence is only read (its current version is recorded as the base the draft came from).

import { randomUUID } from 'node:crypto';
import * as sqlDb from '../db/agentQueries.js';
import { parseEvidenceList } from '../engine/evidence.js';
import { mentionsOperatorId } from '../engine/rootCause.js';
import { action, fail, workingDate } from './common.js';
import { capaKeyFrom } from './views.js';
import { findCapa } from './capaData.js';
import { loadSopPage } from './getSopSteps.js';

/** Checks each parsed evidence id against the database (and the SOP page just read). Returns the bad ones. */
export async function unresolvedEvidence(ids, { db, page, sop, capa }) {
  const bad = [];
  const capaCache = new Map([[capa.issueKey, capa]]);
  const capaOf = async (key) => {
    if (!capaCache.has(key)) capaCache.set(key, await db.getCapa(key));
    return capaCache.get(key);
  };
  for (const e of ids) {
    if (e.invalid) { bad.push({ id: e.raw, why: e.invalid }); continue; }
    let ok = false;
    switch (e.kind) {
      case 'signal': ok = await db.signalExists(e.id); break;
      case 'verdict': ok = await db.verdictExists(e.id); break;
      case 'proposal': ok = await db.proposalExists(e.id); break;
      case 'capa': {
        const c = await capaOf(e.key);
        ok = Boolean(c && (e.part === 'baseline' ? c.n0 : c.spikeStart));
        break;
      }
      case 'shifts': ok = Boolean((await capaOf(e.key))?.spikeStart); break;
      case 'training': {
        const c = await capaOf(e.key);
        ok = Boolean(c && (await db.activeRosterByShift(c.stationId)).has(e.shift));
        break;
      }
      case 'station-rate': {
        const s = await db.stationByCode(e.station);
        ok = Boolean(s && e.from <= e.to && (await db.productionTotals([s.id], e.from, e.to)).length);
        break;
      }
      case 'ml': {
        const s = await db.stationByCode(e.station);
        ok = Boolean(s && await db.mlScoreExists(s.id));
        break;
      }
      case 'sop-step': ok = e.pageId === page.id && sop.steps.some((s) => s.stepNo === e.stepNo); break;
      default: ok = false;
    }
    if (!ok) bad.push({ id: e.raw, why: 'not found in ClosedLoop\'s data' });
  }
  return bad;
}

export async function draftSopChangeBody(payload, { accountId }, deps = {}) {
  const db = deps.db ?? sqlDb;
  const when = deps.when ?? workingDate;
  const found = await findCapa(db, capaKeyFrom(payload), { allowClosed: false });
  if (!found.capa) return found;
  const { capa } = found;

  const stepNo = Math.trunc(Number(payload.stepNo));
  const newText = String(payload.newText ?? '').trim();
  const reason = String(payload.reason ?? '').trim();
  if (!Number.isInteger(stepNo) || stepNo < 1) return fail('BAD_STEP', 'stepNo must be the number of an SOP step (1 or more).');
  if (newText.length < 10) return fail('NO_TEXT', 'newText must be the full new wording of the step.');
  if (newText.length > 1500 || reason.length > 2000) return fail('TOO_LONG', 'Keep the step under 1,500 characters and the reason under 2,000.');
  if (reason.length < 10) return fail('NO_REASON', 'Give the reason for the change, with the numbers behind it.');
  if (mentionsOperatorId(newText) || mentionsOperatorId(reason)) return fail('NAMES_A_PERSON', 'An SOP change names stations and steps, never operators.');

  const ids = parseEvidenceList(payload.evidenceIds);
  if (!ids.length) return fail('NO_EVIDENCE', 'Pass the evidence ids returned by get-capa-evidence, get-open-signals, get-verdict, rank-stations or get-sop-steps.');

  const { asOf } = await when();
  const r = await loadSopPage({ capa, pageId: null }, { ...deps, db, asOf });
  if (!r.page) return r;
  const { page, sop } = r;
  const maxStep = Math.max(...sop.steps.map((s) => s.stepNo));
  const before = sop.steps.find((s) => s.stepNo === stepNo) ?? null;
  if (!before && stepNo !== maxStep + 1) return fail('NO_SUCH_STEP', `${page.title} has steps 1 to ${maxStep}. Change one of them, or add step ${maxStep + 1}.`);

  const bad = await unresolvedEvidence(ids, { db, page, sop, capa });
  if (bad.length) {
    return fail('UNKNOWN_EVIDENCE', `These evidence ids do not exist: ${bad.map((b) => b.id).join(', ')}. Use only ids the actions returned.`, { unknown: bad });
  }

  const id = randomUUID();
  await db.supersedeDrafts(capa.issueKey);
  await db.insertDraftSopChange({
    id, capaKey: capa.issueKey, pageId: page.id, baseVersion: page.version, stepNo,
    beforeText: before ? before.instruction : null, afterText: newText, reason,
    evidence: ids.map((e) => e.raw), sopCode: r.sopCode, draftedBy: accountId, batchId: capa.batchId ?? null, demo: Boolean(capa.demo),
  });
  return {
    saved: true,
    status: 'DRAFT',
    draftId: id,
    capaKey: capa.issueKey,
    sop: { code: r.sopCode, pageId: page.id, title: page.title, draftedFromConfluenceVersion: page.version },
    step: { stepNo, before: before ? { instruction: before.instruction, keyPoint: before.keyPoint, reason: before.reason } : null, after: newText, isNewStep: !before },
    reason,
    evidenceIds: ids.map((e) => e.raw),
    next: 'Waiting for approval by a person on the CAPA. The SOP page is unchanged until then; training tasks and the shift brief follow approval.',
  };
}

export const draftSopChange = action('draft-sop-change', (p, c) => draftSopChangeBody(p, c));
