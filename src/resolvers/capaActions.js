// Resolvers for the CAPA panel's decisions (M6) and the shift supervisors on the Setup tab. Each runs
// as the user who clicked: the issue comes from the invocation context (the ticket the panel is
// open on) and the caller from context.accountId, never from the payload. The work itself is in
// src/capa/approval.js.

import { userMessage } from '../lib/plainError.js';
import {
  approveSopChange, assignWaitingTasks, followUpApproval, markTrained, readSupervisors, rejectSopChange, SUPERVISORS_KEY,
} from '../capa/approval.js';
import { approvalDeps } from '../capa/approvalDeps.js';
import { closeCapa } from '../capa/close.js';
import { formFor, submitForm } from '../capa/investigationForm.js';
import { backfillFixedClosures, writePendingAuditPacks } from '../capa/auditPack.js';
import { rosterShifts } from '../db/approvalQueries.js';
import { getSetting, setSetting } from '../db/queries.js';
import { loadConfig } from '../jobs/detect.js';
import { agentJira } from '../jira/agentJira.js';

const issueOf = (context) => context?.extension?.issue?.key ?? null;

/** Runs a panel decision: checks the panel's context, turns a throw into { ok: false, message }. */
function decision(name, pendingMigrations, fn) {
  return async ({ payload, context }) => {
    const capaKey = issueOf(context);
    if (!capaKey) return { ok: false, code: 'NO_ISSUE', message: 'Open this from a CAPA ticket.' };
    if (!context?.accountId) return { ok: false, code: 'NO_USER', message: 'Sign in to Jira to decide on a change.' };
    if ((await pendingMigrations()).length) return { ok: false, code: 'NEEDS_SETUP', message: 'ClosedLoop needs its setup run first.' };
    try {
      return await fn({ capaKey, accountId: context.accountId, payload: payload ?? {} });
    } catch (e) {
      console.error(`[panel] ${name} on ${capaKey}: ${e?.stack ?? e}`);
      return { ok: false, code: 'ERROR', message: `ClosedLoop could not ${name}. ${userMessage(e, `trying to ${name}`)}` };
    }
  };
}

export function defineCapaResolvers(resolver, { pendingMigrations }) {
  resolver.define('approveSopChange', decision('approve the change', pendingMigrations, ({ capaKey, accountId, payload }) => (
    approveSopChange({ capaKey, accountId, changeId: payload.changeId }, approvalDeps()))));

  resolver.define('rejectSopChange', decision('reject the change', pendingMigrations, ({ capaKey, accountId, payload }) => (
    rejectSopChange({ capaKey, accountId, changeId: payload.changeId, reason: payload.reason }, approvalDeps()))));

  resolver.define('retryFollowUp', decision('finish the training tasks and brief', pendingMigrations, ({ capaKey, accountId, payload }) => (
    followUpApproval({ capaKey, accountId, changeId: payload.changeId, moveStatus: true }, approvalDeps()))));

  resolver.define('markTrained', decision('mark training', pendingMigrations, ({ capaKey, accountId, payload }) => (
    markTrained({ capaKey, accountId, shift: String(payload.shift ?? ''), operatorIds: payload.operatorIds }, approvalDeps()))));

  // M9: close a CAPA (with proof, or a manager's close without proof and with a systemic cause).
  resolver.define('closeCapa', decision('close the CAPA', pendingMigrations, ({ capaKey, accountId, payload }) => (
    closeCapa({ capaKey, accountId, reason: String(payload.reason ?? '').slice(0, 2000) }))));

  // Rovo unavailable: the investigation filled in on the panel runs the agent's own actions' code.
  resolver.define('getInvestigationForm', decision('open the investigation form', pendingMigrations, ({ capaKey }) => formFor(capaKey)));
  resolver.define('submitInvestigation', decision('save the investigation', pendingMigrations, ({ capaKey, accountId, payload }) => (
    submitForm({ capaKey, accountId, form: payload ?? {} }))));

  // Audit pack pages waiting to be written, written now as the user who has ClosedLoop open.
  resolver.define('writeAuditPacks', async ({ context }) => {
    if (!context?.accountId || (await pendingMigrations()).length) return { written: [], failed: [], waiting: 0 };
    try { await backfillFixedClosures(); } catch (e) { console.error(`[audit] backfill: ${e.message}`); }
    return writePendingAuditPacks({ limit: 5 });
  });

  // ---------- shift supervisors (Setup tab) ----------

  resolver.define('getSupervisors', async () => {
    if ((await pendingMigrations()).length) return { pending: true, rows: [] };
    const [shifts, set] = await Promise.all([rosterShifts(), readSupervisors(getSetting)]);
    return { rows: shifts.map((s) => ({ ...s, key: `${s.line}|${s.shift}`, supervisor: set[`${s.line}|${s.shift}`] ?? null })) };
  });

  resolver.define('searchUsers', async ({ payload }) => {
    const q = String(payload?.query ?? '').trim().slice(0, 80);
    if (q.length < 2) return { users: [] };
    const { projectKey } = await loadConfig();
    if (!projectKey) return { users: [], error: 'Run Setup first: supervisors are people who can be assigned CAPA project issues.' };
    try {
      return { users: await agentJira.assignableUsers(projectKey, q) };
    } catch (e) {
      return { users: [], error: userMessage(e, 'searching for people') };
    }
  });

  resolver.define('setSupervisor', async ({ payload }) => {
    const key = String(payload?.key ?? '');
    if (!/^[A-Z0-9]+\|[A-Za-z0-9]+$/.test(key)) return { error: 'Unknown line or shift.' };
    const set = await readSupervisors(getSetting);
    if (payload?.accountId) set[key] = { accountId: String(payload.accountId), displayName: String(payload.displayName ?? '').slice(0, 120) || null };
    else delete set[key];
    await setSetting(SUPERVISORS_KEY, JSON.stringify(set));
    // Training tasks created while this shift had no supervisor go to the new one now (as the user).
    let tasks = { assigned: [], errors: [] };
    if (set[key] && !(await pendingMigrations()).length) {
      try {
        tasks = await assignWaitingTasks({ key, supervisor: set[key] }, approvalDeps());
      } catch (e) {
        tasks = { assigned: [], errors: [userMessage(e, 'assigning the waiting training tasks')] };
      }
      if (tasks.errors.length) console.warn(`[setup] supervisor ${key}: could not assign ${tasks.errors.join('; ')}`);
    }
    return { ok: true, supervisor: set[key] ?? null, assignedTasks: tasks.assigned, assignErrors: tasks.errors };
  });
}
