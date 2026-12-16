// Resolvers for the Data tab's "ML station scores" card. The account id comes from the invocation
// context; Jira calls (admin check, display names) are made as the user.

import { userMessage } from '../lib/plainError.js';
import api, { route } from '@forge/api';
import { loadStations } from '../db/importQueries.js';
import * as db from '../db/mlScoreQueries.js';
import { loadConfig } from '../jobs/detect.js';
import { agentJira } from '../jira/agentJira.js';
import { cardState, checkUpload, confirmUpload, deleteOne, switchTo } from '../jobs/mlScoreUpload.js';

async function displayNames(ids) {
  const out = {};
  for (const id of ids.slice(0, 20)) {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/user?accountId=${id}`, { headers: { Accept: 'application/json' } });
      if (res.ok) out[id] = (await res.json()).displayName ?? null;
    } catch (e) {
      // A name we cannot read is shown as "someone".
    }
  }
  return out;
}

async function isAdmin() {
  try {
    const { projectKey } = await loadConfig();
    return projectKey ? await agentJira.isProjectAdmin(projectKey) : false;
  } catch (e) {
    return false;
  }
}

const deps = () => ({ db, loadStations, displayNames, isAdmin });
const str = (v) => (typeof v === 'string' ? v : '');

export function defineMlScoreResolvers(resolver, { pendingMigrations, queueSetup }) {
  const guard = (fn) => async ({ payload, context }) => {
    const pending = await pendingMigrations();
    if (pending.length) {
      // Like an import: the database update runs by itself; the card waits and asks again.
      if (queueSetup) await queueSetup();
      return { ok: false, needsSetup: true, errors: ['Updating the database for station scores. This takes a few seconds.'] };
    }
    try {
      return await fn({ payload: payload ?? {}, accountId: context?.accountId ?? null });
    } catch (e) {
      console.error(`[ml-scores] ${e?.stack ?? e}`);
      return { ok: false, errors: [userMessage(e, 'working with the station scores')] };
    }
  };
  resolver.define('getMlScores', guard(({ accountId }) => cardState({ accountId }, deps())));
  resolver.define('checkMlScores', guard(({ payload }) => checkUpload({ csv: str(payload.csv), card: str(payload.card) }, deps())));
  resolver.define('confirmMlScores', guard(({ payload, accountId }) => (
    confirmUpload({ csv: str(payload.csv), card: str(payload.card), fileName: str(payload.fileName), token: str(payload.token), accountId }, deps()))));
  resolver.define('deleteMlScores', guard(({ payload, accountId }) => deleteOne({ versionId: String(payload.versionId ?? ''), accountId }, deps())));
  resolver.define('switchMlScores', guard(({ payload, accountId }) => (
    switchTo({ targetId: payload.targetId ? String(payload.targetId) : null, accountId }, deps()))));
}
