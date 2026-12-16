// get-open-signals: open detection signals in the last 8 weeks, with station, week, rule and rate
// against the normal rate. Reads the signals table only.

import * as sqlDb from '../db/agentQueries.js';
import { action, fail, workingDate } from './common.js';
import { agentJira } from '../jira/agentJira.js';
import { addDays, lineCode, openSignals, truthy } from './views.js';

export async function getOpenSignalsBody(payload, _ctx, db = sqlDb, when = workingDate, jira = null) {
  let line = null;
  if (payload.line !== undefined && payload.line !== null && String(payload.line).trim() !== '') {
    line = lineCode(payload.line);
    if (!line) return fail('BAD_LINE', `"${payload.line}" is not a line. Use a line code such as L2 or "Line 2".`);
  }
  const { asOf, simDate } = await when();
  const [signals, capas] = await Promise.all([db.openSignals(addDays(asOf, -56), asOf), db.loadCapas()]);
  const keys = [...new Set(signals.filter((s) => s.capaKey && s.status !== 'WATCH').map((s) => s.capaKey))];
  const jiraStatus = jira && keys.length ? await jira.issueStatuses(keys) : {};
  return { ...openSignals({ signals, capas, line, asOf, includeWatch: truthy(payload.includeWatch), jiraStatus }), simulatedDate: simDate ?? null };
}

export const getOpenSignals = action('get-open-signals', (p, c) => getOpenSignalsBody(p, c, sqlDb, workingDate, agentJira));
