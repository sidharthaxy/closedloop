// propose-root-cause: saves the agent's root cause as a proposal for people to review. The CAPA's
// recorded cause is not changed (people decide), and nothing is closed.
//
// Guardrails in code (src/engine/rootCause.js): operator or human error needs a systemic cause; a
// cause that only blames a person is rejected; after a reopen a cause already tried is rejected;
// "training alone" is never proposed twice; no operator ids in the text.

import { randomUUID } from 'node:crypto';
import * as sqlDb from '../db/agentQueries.js';
import { agentJira } from '../jira/agentJira.js';
import { checkProposal, CATEGORIES } from '../engine/rootCause.js';
import { evidenceId } from '../engine/evidence.js';
import { stationLabel } from '../lib/present.js';
import { methodFirst, stepCheck } from '../engine/stepCheck.js';
import { action, fail, workingDate } from './common.js';
import { capaKeyFrom } from './views.js';
import { findCapa } from './capaData.js';
import { loadSopPage } from './getSopSteps.js';

/**
 * The CAPA's SOP steps for the METHOD_FIRST rule: { sopCode, steps } or null when the page cannot be
 * read (no QMS space, no SOP page yet): then the rule is not applied and the result says so.
 */
async function sopStepsOf(capa, db) {
  try {
    const { asOf } = await workingDate();
    const r = await loadSopPage({ capa }, { db, asOf });
    return r.page ? { sopCode: r.sopCode, steps: r.sop.steps } : null;
  } catch (e) {
    console.warn(`[action] propose-root-cause: SOP of ${capa.issueKey} not read: ${e.message}`);
    return null;
  }
}

const t = (s, marks) => ({ type: 'text', text: s, ...(marks ? { marks } : {}) });
const para = (...c) => ({ type: 'paragraph', content: c });

/** The Jira comment the user posts through the agent (ADF). Station and step only, never people. */
export function proposalComment({ capa, category, systemicCause, reasoning, via = 'agent' }) {
  return {
    type: 'doc',
    version: 1,
    content: [
      para(t(via === 'panel' ? 'Root cause entered in the ClosedLoop CAPA panel (for review, not decided)' : 'Root cause proposed by the ClosedLoop agent (for review, not decided)', [{ type: 'strong' }])),
      para(t('Where: '), t(`${stationLabel(capa.stationCode)}, shift ${capa.shift}`)),
      para(t('Category: '), t(CATEGORIES[category] ?? category)),
      para(t('Systemic cause: '), t(systemicCause)),
      ...(reasoning ? [para(t('Why: '), t(String(reasoning).slice(0, 1500)))] : []),
      para(t('A person decides. ClosedLoop keeps the CAPA open until the data proves a fix held at day 30, 60 and 90.')),
    ],
  };
}

export async function proposeRootCauseBody(payload, { accountId }, db = sqlDb, jira = agentJira, sopSteps = sopStepsOf, { via = 'agent' } = {}) {
  const found = await findCapa(db, capaKeyFrom(payload), { allowClosed: false });
  if (!found.capa) return found;
  const { capa } = found;
  const systemicCause = String(payload.systemicCause ?? '').trim().slice(0, 2000);
  const reasoning = String(payload.reasoning ?? '').trim().slice(0, 4000);
  const history = await db.proposalsOf(capa.issueKey);
  const checked = checkProposal({ category: payload.category, systemicCause, reasoning }, capa, history);
  if (checked.error) {
    const { code, message, ...extra } = checked.error;
    return fail(code, message, extra);
  }
  // Training alone cannot fix a step that gives people nothing to check (follow-up to M5).
  let stepChecked = null;
  if (checked.category === 'TRAINING') {
    const sop = await sopSteps(capa, db);
    if (sop) {
      stepChecked = stepCheck(sop.steps, capa.defectCode, payload.stepNo ?? null);
      const refused = methodFirst('TRAINING', stepChecked, sop.sopCode);
      if (refused) {
        const { code, message, ...extra } = refused;
        return fail(code, message, extra);
      }
    }
  }

  const round = Number(capa.reopenCount ?? 0);
  const id = randomUUID();
  await db.insertProposal({ id, capaKey: capa.issueKey, round, category: checked.category, systemicCause, reasoning, proposedBy: accountId, batchId: capa.batchId ?? null, demo: Boolean(capa.demo) });
  let commented = false;
  try {
    commented = await jira.addComment(capa.issueKey, proposalComment({ capa, category: checked.category, systemicCause, reasoning, via }));
  } catch (e) {
    console.warn(`[action] propose-root-cause: comment on ${capa.issueKey} failed: ${e.message}`);
  }
  return {
    saved: true,
    status: 'PROPOSED',
    proposalId: id,
    evidenceId: evidenceId.proposal(id),
    capaKey: capa.issueKey,
    category: checked.category,
    categoryText: CATEGORIES[checked.category],
    systemicCause,
    round,
    commentedOnJira: commented,
    ...(checked.category === 'TRAINING' ? { sopStepCheck: stepChecked ?? 'SOP page not readable, so the step was not checked' } : {}),
    next: 'A person reviews the proposal. To fix it, draft a change to one SOP step with draft-sop-change; nothing is approved or closed by the agent.',
  };
}

export const proposeRootCause = action('propose-root-cause', (p, c) => proposeRootCauseBody(p, c));
