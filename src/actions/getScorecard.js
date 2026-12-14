// get-scorecard: share of CAPAs whose fix held, by root-cause category. Reads capas, verdicts and
// the agent's proposals.

import * as sqlDb from '../db/agentQueries.js';
import { action, workingDate } from './common.js';
import { scorecard } from './views.js';

export async function getScorecardBody(_payload, _ctx, db = sqlDb, when = workingDate) {
  const { asOf, simDate } = await when();
  const [capas, verdicts, proposalCats] = await Promise.all([db.loadCapas(), db.verdictOutcomes(), db.latestProposalCategories()]);
  return { ...scorecard({ capas, verdicts, proposalCats }), asOf, simulatedDate: simDate ?? null };
}

export const getScorecard = action('get-scorecard', (p, c) => getScorecardBody(p, c));
