// get-verdict: a CAPA's latest checkpoint verdict (n1, x1, p1, 95% upper bound, p-value), when the
// clock started, the next check date, and the simulated date if the Demo tab's slider set one.
// Reads the verdicts the daily check stored; computes nothing new.

import * as sqlDb from '../db/agentQueries.js';
import { loadVerdictCfg } from '../jobs/verify.js';
import { action, workingDate } from './common.js';
import { capaKeyFrom, verdictView } from './views.js';
import { findCapa } from './capaData.js';

export async function getVerdictBody(payload, _ctx, db = sqlDb, when = workingDate, cfgOf = loadVerdictCfg) {
  const found = await findCapa(db, capaKeyFrom(payload));
  if (!found.capa) return found;
  const { asOf, simDate } = await when();
  const [verdicts, cfg] = await Promise.all([db.verdictsOf(found.capa.issueKey), cfgOf()]);
  return verdictView({ capa: found.capa, verdicts: verdicts.filter((v) => v.asOf <= asOf), cfg, asOf, simDate });
}

export const getVerdict = action('get-verdict', (p, c) => getVerdictBody(p, c));
