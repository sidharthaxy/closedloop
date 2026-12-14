// get-sop-steps: the step table of an SOP page (Step, Instruction, Key point, Reason), for a CAPA's
// station or a page id. The SOP itself lives in Confluence, so this reads the current page as the
// user (one GET); it never writes.

import * as sqlDb from '../db/agentQueries.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { readSop } from '../confluence/sopTable.js';
import { evidenceId } from '../engine/evidence.js';
import { stepCheck } from '../engine/stepCheck.js';
import { action, fail, workingDate } from './common.js';
import { capaKeyFrom } from './views.js';
import { findCapa, sopOf } from './capaData.js';

/** Finds and reads the SOP page: { page, sop, sopCode, space } or a fail(...) object. */
export async function loadSopPage({ capa, pageId }, { db = sqlDb, confluence = sopClient, space = qmsSpace, asOf }) {
  const qms = await space();
  let sopCode = null;
  let id = pageId ? String(pageId) : null;
  if (!id) {
    if (!qms) return fail('NO_QMS_SPACE', 'The QMS space is not set up yet: run Setup on the ClosedLoop page.');
    sopCode = (await sopOf(db, capa, asOf)).code;
    const hit = await confluence.findSopPage(qms.spaceId, sopCode);
    if (!hit) {
      return fail('NO_SOP_PAGE', `No SOP page for ${sopCode} in space ${qms.spaceKey}. Create it from "SOP template" under SOPs, with a title that starts with ${sopCode}.`, { sopCode });
    }
    id = hit.id;
  }
  const page = await confluence.readPage(id);
  if (!page) return fail('NO_SUCH_PAGE', `Confluence page ${id} does not exist or you cannot see it.`);
  if (qms && page.spaceId !== qms.spaceId) return fail('NOT_AN_SOP', `Page ${id} is not in the QMS space (${qms.spaceKey}).`);
  const sop = readSop(page.storage);
  if (!sop.steps.length) return fail('NO_STEP_TABLE', `"${page.title}" has no step table with Step and Instruction columns (copy "SOP template").`);
  return { page, sop, sopCode: sop.details.sopCode ?? sopCode, space: qms };
}

export async function getSopStepsBody(payload, _ctx, deps = {}) {
  const db = deps.db ?? sqlDb;
  const when = deps.when ?? workingDate;
  const pageId = String(payload.pageId ?? '').trim() || null;
  if (pageId && !/^\d{1,20}$/.test(pageId)) return fail('BAD_PAGE_ID', `"${pageId}" is not a Confluence page id.`);
  let capa = null;
  if (!pageId) {
    const found = await findCapa(db, capaKeyFrom(payload));
    if (!found.capa) return found;
    capa = found.capa;
  }
  const { asOf } = await when();
  const r = await loadSopPage({ capa, pageId }, { ...deps, db, asOf });
  if (!r.page) return r;
  return {
    capaKey: capa?.issueKey ?? null,
    page: { id: r.page.id, title: r.page.title, confluenceVersion: r.page.version, space: r.space?.spaceKey ?? null },
    sopCode: r.sopCode,
    details: r.sop.details,
    steps: r.sop.steps.map((s) => ({ ...s, evidenceId: evidenceId.sopStep(r.page.id, s.stepNo) })),
    // Values from the part drawing or specification, on the same page: the only source for a number in a new step.
    specs: (r.sop.specs ?? []).map((s) => ({ ...s, evidenceId: evidenceId.sopSpec(r.page.id, s.row) })),
    defectCheck: capa ? stepCheck(r.sop.steps, capa.defectCode) : null,
    source: ['Confluence page (current version, read as you)'],
  };
}

export const getSopSteps = action('get-sop-steps', (p, c) => getSopStepsBody(p, c));
