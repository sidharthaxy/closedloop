// draft-sop-change: saves a DRAFT change to one SOP step, for a person to approve or reject on the
// CAPA (M6). Rejected if any evidence id does not resolve to stored data, or if the new step states a
// number with a unit that is not in the current SOP or the cited evidence (the agent never invents a
// spec value). Never publishes: the SOP page in Confluence is only read (its current version is
// recorded as the base the draft came from).

import { randomUUID } from 'node:crypto';
import * as sqlDb from '../db/agentQueries.js';
import { parseEvidenceList } from '../engine/evidence.js';
import { INTERNAL_REF_MESSAGE, internalReference, mentionsOperatorId } from '../engine/rootCause.js';
import { unsourcedQuantities } from '../engine/quantities.js';
import { missingSpecSources } from '../engine/specCitation.js';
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
        ok = Boolean(s && await db.mlScoreExists(s.id, s.code ?? e.station));
        break;
      }
      case 'sop-step': ok = e.pageId === page.id && sop.steps.some((s) => s.stepNo === e.stepNo); break;
      case 'sop-spec': ok = e.pageId === page.id && (sop.specs ?? []).some((s) => s.row === e.row); break;
      default: ok = false;
    }
    if (!ok) bad.push({ id: e.raw, why: 'not found in ClosedLoop\'s data' });
  }
  return bad;
}

const ENTITIES = { nbsp: ' ', plusmn: '±', deg: '°', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', middot: '·', micro: 'µ' };

/** Plain text of a Confluence storage page (tags dropped, common entities decoded). */
export function storageText(storage) {
  return String(storage ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

/** The figures a cited CAPA id stands for, as text the quantity check can read ("2.75%", …). */
async function evidenceFigures(ids, { db, capa }) {
  const out = [];
  const pct = (x, n) => (n ? [1, 2, 3].map((d) => `${((100 * x) / n).toFixed(d)}%`).join(' ') : '');
  for (const e of ids) {
    if (e.kind !== 'capa' && e.kind !== 'shifts') continue;
    const c = e.key === capa.issueKey ? capa : await db.getCapa(e.key);
    if (!c) continue;
    out.push(pct(c.x0, c.n0), pct(c.spikeX, c.spikeN));
  }
  return out;
}

export const UNSOURCED_MESSAGE = 'Do not invent values. Refer to the part drawing or the spec instead (for example "tighten to the torque on the part drawing"), '
  + 'or quote a value that is in the current SOP or in the evidence you cite.';

/**
 * reasonHi (optional): the agent's Hindi wording of the reason, for the Hindi section of the shift
 * brief. It must be Hindi (Devanagari script) and may state no number the English reason or the new
 * step does not, so a translation cannot add a figure.
 */
export function checkReasonHi(reasonHi, english) {
  if (!reasonHi) return null;
  if (reasonHi.length > 2000) return fail('TOO_LONG', 'Keep reasonHi under 2,000 characters.');
  if (!/[\u0900-\u097F]/.test(reasonHi)) return fail('NOT_HINDI', 'reasonHi must be the reason written in Hindi (Devanagari script). Leave it out if you cannot write it.');
  if (mentionsOperatorId(reasonHi)) return fail('NAMES_A_PERSON', 'An SOP change names stations and steps, never operators.');
  const nums = (s) => String(s).match(/\d+(?:[.,]\d+)?/g) ?? [];
  const known = new Set(nums(english));
  const extra = [...new Set(nums(reasonHi))].filter((n) => !known.has(n));
  if (extra.length) return fail('UNSOURCED_NUMBER', `reasonHi states ${extra.map((n) => `"${n}"`).join(', ')}, which the English reason does not. Translate the reason; keep every number as it is.`, { values: extra });
  return null;
}

export async function draftSopChangeBody(payload, { accountId }, deps = {}) {
  const db = deps.db ?? sqlDb;
  const when = deps.when ?? workingDate;
  const found = await findCapa(db, capaKeyFrom(payload), { allowClosed: false });
  if (!found.capa) return found;
  const { capa } = found;

  const stepNo = Math.trunc(Number(payload.stepNo));
  let newText = String(payload.newText ?? '').trim();
  const reason = String(payload.reason ?? '').trim();
  const reasonHi = String(payload.reasonHi ?? '').trim();
  if (!Number.isInteger(stepNo) || stepNo < 1) return fail('BAD_STEP', 'stepNo must be the number of an SOP step (1 or more).');
  if (newText.length < 10) return fail('NO_TEXT', 'newText must be the full new wording of the step.');
  if (newText.length > 1500 || reason.length > 2000) return fail('TOO_LONG', 'Keep the step under 1,500 characters and the reason under 2,000.');
  if (reason.length < 10) return fail('NO_REASON', 'Give the reason for the change, with the numbers behind it.');
  if (mentionsOperatorId(newText) || mentionsOperatorId(reason)) return fail('NAMES_A_PERSON', 'An SOP change names stations and steps, never operators.');
  const ref = internalReference(newText) ?? internalReference(reason) ?? internalReference(reasonHi);
  if (ref) return fail('INTERNAL_REFERENCE', `The change says "${ref}". ${INTERNAL_REF_MESSAGE}`);
  const hiProblem = checkReasonHi(reasonHi, `${reason} ${newText}`);
  if (hiProblem) return hiProblem;

  // The SOP change follows a recorded root cause (live 15 Dec: the agent said it had proposed one
  // without calling propose-root-cause). A proposal of the CAPA's current round is required.
  const round = Number(capa.reopenCount ?? 0);
  const proposals = (await db.proposalsOf(capa.issueKey)) ?? [];
  if (!proposals.some((p) => Number(p.round ?? 0) === round && p.source !== 'closed')) {
    return fail('NO_ROOT_CAUSE', `No root cause is recorded for ${capa.issueKey} yet. Call propose-root-cause first, then draft the SOP change.`);
  }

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

  // A value with a unit (25 Nm, 3 mm, 40 °C, 5 s, 95 %) must come from the current SOP or the cited evidence.
  // A value quoted from the part specification names its source in full (drawing, revision, note).
  // The source is added here rather than refused: a refusal made Rovo ask the person to confirm the
  // same draft twice (live 20 Dec). The source text is the page's own, so nothing is invented.
  const uncited = missingSpecSources(newText, sop.specs);
  if (uncited.length) {
    const sources = [...new Set(uncited.map((u) => u.source))].join('; ');
    newText = `${newText.replace(/[\s.]+$/, '')} (${sources}).`;
  }

  const invented = unsourcedQuantities(newText, [storageText(page.storage), ...sop.steps.flatMap((x) => [x.instruction, x.keyPoint, x.reason]), ...(await evidenceFigures(ids, { db, capa }))]);
  if (invented.length) {
    return fail('UNSOURCED_NUMBER', `The new step states ${invented.map((q) => `"${q}"`).join(', ')}, which is not in the current SOP or in the evidence cited. ${UNSOURCED_MESSAGE}`, { values: invented });
  }

  const id = randomUUID();
  await db.supersedeDrafts(capa.issueKey);
  await db.insertDraftSopChange({
    id, capaKey: capa.issueKey, pageId: page.id, baseVersion: page.version, stepNo,
    beforeText: before ? before.instruction : null, afterText: newText, reason, reasonHi: reasonHi || null,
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
    reasonHi: reasonHi || null,
    evidenceIds: ids.map((e) => e.raw),
    next: 'Waiting for approval by a person on the CAPA. The SOP page is unchanged until then; training tasks and the shift brief follow approval.',
  };
}

export const draftSopChange = action('draft-sop-change', (p, c) => draftSopChangeBody(p, c));
