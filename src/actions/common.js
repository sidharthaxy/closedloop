// Shared plumbing for the Rovo actions (M5).
//
// - The caller is read from the invocation context (context.principal.accountId, the second handler
//   argument), never from the payload: inputs come from the model.
// - Every action returns compact JSON. A failure is a clear error object { ok: false, error: { code,
//   message } }, never a thrown exception, so the agent can tell the user what went wrong.
// - Each action stops itself well under Rovo's 55 s action limit (ACTION_BUDGET_MS).

import { ensureSchema } from '../db/schema.js';
import { getSimDate, todayUtc } from '../lib/asOf.js';

export const ACTION_BUDGET_MS = 25_000;

export const fail = (code, message, extra = {}) => ({ ok: false, error: { code, message, ...extra } });

/** The working date: the Demo tab's simulated date if one is set, else today. */
export async function workingDate() {
  const simDate = await getSimDate();
  return { asOf: simDate ?? todayUtc(), simDate, today: todayUtc() };
}

/** The schema guard (src/db/schema.js): queues the database update when migrations are pending. */
async function schemaState() {
  const { enqueueJob } = await import('../jobs/jobRunner.js');
  return ensureSchema({ enqueue: enqueueJob, reason: 'agent' });
}

/**
 * Wraps an action body: fn(payload, { accountId, payload }) returns a result object or fail(...).
 * deps lets tests skip the database check and the clock.
 */
export function action(name, fn, deps = {}) {
  const check = deps.schema ?? (deps.notSetUp ? async () => ((await deps.notSetUp()) ? { ready: false, neverSetUp: true } : { ready: true }) : schemaState);
  const budget = deps.budgetMs ?? ACTION_BUDGET_MS;
  return async (payload = {}, context = {}) => {
    const started = Date.now();
    const accountId = context?.principal?.accountId ?? null;
    let timer;
    try {
      const schema = await check();
      if (!schema.ready && schema.neverSetUp) {
        return fail('NOT_SET_UP', 'ClosedLoop is not set up on this site yet. Open ClosedLoop from the Apps menu, go to Setup and run it.');
      }
      if (!schema.ready) {
        return fail('UPDATING', 'ClosedLoop is updating its database after an install or upgrade. Ask again in about a minute.');
      }
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(fail('TIMEOUT', `ClosedLoop took longer than ${budget / 1000} s to answer. Try again in a moment.`)), budget);
      });
      const result = await Promise.race([fn(payload ?? {}, { accountId }), timeout]);
      const out = result?.ok === false ? result : { ok: true, ...result };
      console.log(`[action] ${name}: ${out.ok ? 'ok' : out.error.code} in ${Date.now() - started} ms`);
      return out;
    } catch (e) {
      console.error(`[action] ${name}: ${e?.stack ?? e}`);
      const detail = e?.context?.debug?.message;
      return fail('ERROR', `ClosedLoop could not complete ${name}: ${String(e?.message ?? e).slice(0, 300)}${detail ? ` (${detail})` : ''}`);
    } finally {
      clearTimeout(timer);
    }
  };
}
