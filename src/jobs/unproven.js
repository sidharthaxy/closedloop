// The daily "closed without proof" check (M9). Runs as the app, at the end of every verification run
// (the daily trigger and the Demo tab's slider). Lists the CAPAs in Jira's Done category and flags
// each one that has neither a FIXED verdict nor a manager's close of its current round in SQL
// (src/engine/closeRule.js unprovenClosures): one Jira comment per CAPA and round, and the
// `unproven` flag on the closedloop issue property. A CAPA moved to Done around the close rule (a
// workflow without it, or an issue property edited by hand) is caught here, from SQL.

import * as sqlDb from '../db/auditQueries.js';
import { getSetting, setSetting } from '../db/queries.js';
import { latestVerdict, unprovenClosures } from '../engine/closeRule.js';
import { capaJiraClient } from '../jira/capa.js';
import { doc } from '../jira/capaText.js';
import { loadConfig } from './detect.js';

const OTHER_KEY = 'unproven.flaggedOther';

const t = (s, marks) => ({ type: 'text', text: s, ...(marks ? { marks } : {}) });
const para = (...parts) => ({ type: 'paragraph', content: parts.map((x) => (typeof x === 'string' ? t(x) : x)) });

export function unprovenComment({ key, why, asOf, lastVerdict }) {
  const had = lastVerdict ? `Its latest verdict is ${lastVerdict.verdict} (day ${lastVerdict.checkpoint}, ${lastVerdict.asOf}).` : 'It has no verdict yet.';
  return doc(
    para(t('Closed without proof. ', [{ type: 'strong' }]), `ClosedLoop's check as of ${asOf}: ${key} is in Done, but ClosedLoop has no FIXED verdict for it and no manager's close with a systemic root cause and a written reason.`),
    para(why === 'NO_CAPA_ROW' ? 'ClosedLoop has no record of this CAPA, so nothing proves the fix.' : had),
    para('A CAPA closes with proof (FIXED at day 90 against the rate before the spike) or with a project or Jira administrator\'s decision in the ClosedLoop panel. "Operator error" alone never qualifies. Reopen it, or record the decision in the panel.'),
  );
}

export const defaultDeps = () => ({ db: sqlDb, jira: capaJiraClient, loadConfig, getSetting, setSetting });

export async function flagUnprovenClosures(asOf, deps = defaultDeps()) {
  const cfg = await deps.loadConfig();
  if (!cfg.projectKey || !cfg.issueTypeId) return [];
  const done = await deps.jira.doneCapaKeys(cfg.projectKey, cfg.issueTypeId);
  if (!done.length) return [];
  const [capas, verdicts, closures, flags] = await Promise.all([deps.db.loadCapas(), deps.db.allVerdicts(), deps.db.allClosures(), deps.db.unprovenFlags()]);
  const verdictsByKey = new Map();
  for (const v of verdicts) {
    if (!verdictsByKey.has(v.capaKey)) verdictsByKey.set(v.capaKey, []);
    verdictsByKey.get(v.capaKey).push(v);
  }
  let other = {};
  try { other = JSON.parse((await deps.getSetting(OTHER_KEY)) ?? '{}') ?? {}; } catch (e) { other = {}; }
  const flagged = [];
  for (const u of unprovenClosures({ done, capas, verdictsByKey, closures })) {
    const capa = capas.find((c) => c.issueKey === u.key);
    const round = Number(capa?.reopenCount ?? 0);
    if (capa ? flags.get(u.key) === round : other[u.key]) continue;
    try {
      await deps.jira.addComment(u.key, unprovenComment({ ...u, asOf, lastVerdict: latestVerdict(verdictsByKey.get(u.key) ?? []) }));
      await deps.jira.mergeProperty(u.key, { unproven: { flaggedOn: asOf, round } });
      if (capa) await deps.db.markUnprovenFlagged(u.key, round);
      else other[u.key] = asOf;
      flagged.push(u.key);
    } catch (e) {
      console.error(`[unproven] ${u.key}: ${e.message}`);
    }
  }
  if (flagged.some((k) => other[k])) await deps.setSetting(OTHER_KEY, JSON.stringify(other));
  if (flagged.length) console.log(`[unproven] as of ${asOf}: flagged ${flagged.join(', ')}`);
  return flagged;
}
