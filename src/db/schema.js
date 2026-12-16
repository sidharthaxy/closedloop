// The schema guard used by every entry point, so a fresh install or an upgrade never meets a missing
// table. Forge runs avi:forge:upgraded:app only for a new major version, and DDL may only run in the
// job queue, so: UI resolvers and agent actions check for pending migrations and, if there are any,
// queue the setup job (at most once a minute per function instance) and answer "updating"; queue
// jobs apply pending migrations themselves before their work (src/jobs/jobRunner.js); the daily
// trigger queues the update and skips that day's work; the install/upgrade trigger queues setup.
// Once a function instance has seen the schema complete, it does not ask again (a deploy starts new
// instances).

import { listMigrations, pendingMigrations } from './migrations.js';

export const UPDATING_TEXT = 'ClosedLoop is updating its database after an install or upgrade. This takes about a minute; try again then.';
const REQUEUE_MS = 60_000;

let ready = false;
let lastQueued = 0;

/** For tests: forget what this instance has seen. */
export function resetSchemaGuard() {
  ready = false;
  lastQueued = 0;
}

/** Applied migration names; none when the migrations table does not exist yet (before the first setup). */
export async function appliedNames(list = listMigrations) {
  try {
    return (await list()).map((m) => m.name);
  } catch (e) {
    return [];
  }
}

/**
 * { ready: true } when every migration is applied. Otherwise queues the setup job (enqueue('setup', …),
 * at most once a minute) and returns { ready: false, pending, neverSetUp, message }.
 */
export async function ensureSchema({ enqueue = null, reason = 'auto', list = listMigrations, now = Date.now } = {}) {
  if (ready) return { ready: true };
  const applied = await appliedNames(list);
  const pending = pendingMigrations(applied);
  if (!pending.length) {
    ready = true;
    return { ready: true };
  }
  let queued = false;
  if (enqueue && now() - lastQueued > REQUEUE_MS) {
    lastQueued = now();
    try {
      await enqueue('setup', { reason: `schema:${reason}` });
      queued = true;
    } catch (e) {
      console.error(`[schema] could not queue setup: ${e.message}`);
    }
  }
  return { ready: false, pending, neverSetUp: applied.length === 0, queued, message: UPDATING_TEXT };
}

/** The resolver answer while the schema is updating: every shape the pages read an error from. */
export const updatingAnswer = (s) => ({ ok: false, needsSetup: true, updating: true, pending: s.pending, error: s.message, errors: [s.message] });

/**
 * Wraps resolver.define so every resolver defined afterwards waits for the schema, except the
 * exempt ones (setup screens and the app shell, which handle a missing schema themselves).
 */
export function guardResolver(resolver, { exempt = [], enqueue, ensure = ensureSchema } = {}) {
  const define = resolver.define.bind(resolver);
  const skip = new Set(exempt);
  resolver.define = (name, fn) => define(name, skip.has(name) ? fn : async (req) => {
    const s = await ensure({ enqueue, reason: name });
    return s.ready ? fn(req) : updatingAnswer(s);
  });
  resolver.guarded = true;
  return resolver;
}
