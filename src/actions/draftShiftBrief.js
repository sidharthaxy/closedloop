// draft-shift-brief: writes the shift brief for a CAPA's latest SOP change as a Confluence DRAFT
// under "Shift briefs" (never published by the agent), in English or Hindi. Returns the draft's
// page id. Counts per shift only, never operator names.

import * as sqlDb from '../db/agentQueries.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { BRIEF_LANGUAGES, briefStorage } from '../confluence/brief.js';
import { isoWeek, stationLabel, timesNormal } from '../lib/present.js';
import { action, fail, workingDate } from './common.js';
import { capaKeyFrom, coverage, per100 } from './views.js';
import { findCapa, sopOf } from './capaData.js';

const LANG = { en: 'en', english: 'en', hi: 'hi', hindi: 'hi', 'हिन्दी': 'hi', 'हिंदी': 'hi' };

export async function draftShiftBriefBody(payload, _ctx, deps = {}) {
  const db = deps.db ?? sqlDb;
  const confluence = deps.confluence ?? sopClient;
  const when = deps.when ?? workingDate;
  const language = LANG[String(payload.language ?? 'en').trim().toLowerCase()] ?? null;
  if (!language) return fail('BAD_LANGUAGE', `Briefs are written in ${BRIEF_LANGUAGES.join(' or ')} (English or Hindi).`);
  const found = await findCapa(db, capaKeyFrom(payload), { allowClosed: false });
  if (!found.capa) return found;
  const { capa } = found;
  const { asOf } = await when();
  const sop = await sopOf(db, capa, asOf);
  const change = [...sop.own].reverse().find((c) => c.status === 'APPROVED' || c.status === 'DRAFT');
  if (!change) return fail('NO_SOP_CHANGE', `${capa.issueKey} has no SOP change yet. A brief explains a change: draft one with draft-sop-change first.`);
  if (change.status === 'APPROVED' && change.briefPageId) {
    return {
      saved: false, status: 'PUBLISHED', pageId: change.briefPageId, language: 'en+hi',
      forChange: { stepNo: change.stepNo, status: change.status, version: change.newVersion },
      note: 'The approval already published the shift brief in English and Hindi under Shift briefs. Nothing new was written.',
    };
  }
  const space = await (deps.space ?? qmsSpace)();
  if (!space?.briefsPageId) return fail('NO_QMS_SPACE', 'The "Shift briefs" page is not set up: run Setup on the ClosedLoop page.');

  const version = change.newVersion ?? (sop.version !== null ? sop.version + 1 : null);
  const cov = coverage({ roster: await db.activeRosterByShift(capa.stationId), training: sop.training, version, capaKey: capa.issueKey });
  const p0 = capa.n0 ? capa.x0 / capa.n0 : null;
  const spikeWeeks = capa.spikeEnd && capa.spikeEnd !== capa.spikeStart ? `${isoWeek(capa.spikeStart)}–${isoWeek(capa.spikeEnd)}` : String(isoWeek(capa.spikeStart));
  const brief = briefStorage({
    capaKey: capa.issueKey, sopCode: change.sopCode ?? sop.code, stepNo: change.stepNo, status: change.status,
    where: stationLabel(capa.stationCode), shift: capa.shift,
    spike: per100(capa.spikeX, capa.spikeN), normal: p0 === null ? '–' : per100(capa.x0, capa.n0), times: timesNormal(capa.ps, p0) ?? '–',
    spikeWeeks, before: change.beforeText, after: change.afterText, reason: change.reason, coverage: cov,
  }, language);
  const page = await confluence.createPage({ spaceId: space.spaceId, parentId: space.briefsPageId, title: brief.title, storage: brief.storage, draft: true });
  return {
    saved: true,
    status: 'DRAFT',
    pageId: page.id,
    title: brief.title,
    language,
    space: space.spaceKey,
    link: page.base && page.webui ? `${page.base}${page.webui}` : null,
    forChange: { stepNo: change.stepNo, status: change.status },
    note: 'Saved as a Confluence draft, not published. A person reviews and publishes it.',
  };
}

export const draftShiftBrief = action('draft-shift-brief', (p, c) => draftShiftBriefBody(p, c));
