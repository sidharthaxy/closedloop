// Closing a CAPA from the CAPA panel (M9), as the user who clicked.
//
//   closeView: what the panel shows: is there proof (FIXED), the root cause of this round, may this
//              user close without proof, and the audit packs written so far.
//   closeCapa: with proof (a FIXED latest verdict whose own close did not reach Jira) it just moves
//              the CAPA to Done. Without proof it needs a project administrator, a systemic cause and
//              a written reason (src/engine/closeRule.js); it records the decision in SQL, writes it to
//              the closedloop property (which the workflow's close rule reads), moves the CAPA to Done
//              as the user, comments, and writes the audit pack page marked "Closed without proof".
// If Jira refuses the move, nothing of the decision is kept.

import { userMessage } from '../lib/plainError.js';
import * as sqlDb from '../db/auditQueries.js';
import { closeCheck, managerClosure } from '../engine/closeRule.js';
import { CATEGORIES } from '../engine/rootCause.js';
import { agentJira } from '../jira/agentJira.js';
import { doc, STAGE } from '../jira/capaText.js';
import { loadConfig } from '../jobs/detect.js';
import { workingDate } from '../actions/common.js';
import { auditDeps, writeAuditPack } from './auditPack.js';
import { qmsSpace } from '../confluence/sop.js';

export const closeDeps = () => ({ ...auditDeps(), db: sqlDb, jira: agentJira, config: loadConfig, when: workingDate, space: qmsSpace });

const t = (s, marks) => ({ type: 'text', text: s, ...(marks ? { marks } : {}) });
const para = (...parts) => ({ type: 'paragraph', content: parts.map((x) => (typeof x === 'string' ? t(x) : x)) });
const mention = (accountId) => ({ type: 'mention', attrs: { id: accountId } });

async function loadCheck({ capaKey, accountId, reason }, deps) {
  const capa = await deps.db.getCapa(capaKey);
  if (!capa) return { capa: null };
  const { projectKey } = await deps.config();
  const [verdicts, proposals, isManager] = await Promise.all([
    deps.db.verdictsOf(capaKey), deps.db.proposalsOf(capaKey), accountId && projectKey ? deps.jira.isProjectAdmin(projectKey) : false,
  ]);
  return { capa, isManager, check: closeCheck({ capa, verdicts, proposals, isManager, reason }) };
}

/** What the panel's Close section shows. Problems that only depend on the reason are left out. */
export async function closeView({ capaKey, accountId }, deps = closeDeps()) {
  const { capa, isManager, check } = await loadCheck({ capaKey, accountId, reason: 'x'.repeat(40) }, deps);
  if (!capa) return null;
  const packs = await deps.db.closuresOf(capaKey);
  const space = await deps.space();
  return {
    closed: ['CLOSED', 'CLOSED_MANUAL'].includes(capa.stage),
    fixed: check.fixed,
    isManager,
    cause: check.cause ? { category: check.cause.category, label: CATEGORIES[check.cause.category] ?? check.cause.category, systemicCause: check.cause.systemicCause, systemic: check.systemic } : null,
    problems: check.manager.problems,
    auditPacks: packs.map((p) => ({
      basis: p.basis, decidedOn: p.decidedOn, status: p.status, title: p.pageTitle,
      url: p.pageId && space?.spaceKey ? `/wiki/spaces/${space.spaceKey}/pages/${p.pageId}` : null,
    })),
  };
}

export async function closeCapa({ capaKey, accountId, reason }, deps = closeDeps()) {
  const { capa, check } = await loadCheck({ capaKey, accountId, reason }, deps);
  if (!capa) return { ok: false, code: 'NOT_A_CAPA', message: `${capaKey} is not a ClosedLoop CAPA.` };

  if (check.fixed && !['CLOSED', 'CLOSED_MANUAL'].includes(capa.stage)) {
    await deps.jira.transitionToCategory(capaKey, 'done');
    return { ok: true, basis: 'FIXED', message: `${capaKey} moved to Done: its latest verdict is FIXED.` };
  }
  if (!check.manager.allowed) return { ok: false, code: 'NOT_ALLOWED', problems: check.manager.problems, message: check.manager.problems.join(' ') };

  const { asOf, simDate } = await deps.when();
  const round = Number(capa.reopenCount ?? 0);
  const closure = { ...managerClosure({ cause: check.cause, reason, accountId, on: asOf }), round };
  const row = {
    id: `manager-${capaKey}-${round}-${Date.now()}`, capaKey, round, basis: 'MANAGER', decidedOn: asOf, decidedBy: accountId,
    reason: closure.reason, causeCategory: check.cause.category, systemicCause: check.cause.systemicCause,
    simulated: Boolean(simDate), batchId: capa.batchId ?? null, demo: Boolean(capa.demo),
  };
  await deps.db.insertClosure(row);
  await deps.jira.mergeProperty(capaKey, { closure });
  try {
    await deps.jira.transitionToCategory(capaKey, 'done');
  } catch (e) {
    await deps.jira.mergeProperty(capaKey, { closure: null }).catch(() => null);
    await deps.db.deleteClosure(row.id);
    return { ok: false, code: 'JIRA_REFUSED', message: `Jira did not move ${capaKey} to Done: ${userMessage(e, 'closing the CAPA')}` };
  }
  await deps.db.updateCapa(capaKey, { stage: STAGE.CLOSED_MANUAL, outcome: 'CLOSED_MANUAL', closedOn: asOf });
  await deps.jira.mergeProperty(capaKey, { stage: STAGE.CLOSED_MANUAL });
  await deps.jira.addComment(capaKey, doc(
    para(t('Closed without proof', [{ type: 'strong' }]), ' by ', mention(accountId), `, on ${asOf}. No FIXED verdict: the defect data has not shown that the fix held.`),
    para(`Reason: ${closure.reason}`),
    para(`Systemic root cause (${CATEGORIES[check.cause.category] ?? check.cause.category}): ${check.cause.systemicCause}`),
    para('ClosedLoop keeps checking the data at day 30, 60 and 90; a Not fixed verdict reopens this CAPA.'),
  ));
  let auditPack = null;
  try {
    const space = await deps.space();
    if (space?.auditPacksPageId && await deps.db.claimAuditPack(row.id)) {
      const done = await writeAuditPack({ ...row, status: 'WRITING' }, space, deps);
      auditPack = { title: done.pageTitle, url: `/wiki/spaces/${space.spaceKey}/pages/${done.pageId}` };
    }
  } catch (e) {
    console.error(`[close] audit pack for ${capaKey}: ${e.message}`);
    await deps.db.setAuditPage(row.id, { status: 'FAILED', error: userMessage(e, 'writing the audit pack') });
  }
  return { ok: true, basis: 'MANAGER', auditPack, message: `${capaKey} closed without proof.${auditPack ? '' : ' The audit pack will be written the next time the panel opens.'}` };
}
