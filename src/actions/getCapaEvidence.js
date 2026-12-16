// get-capa-evidence: a CAPA's defect code and verdict basis, normal / spike / after-fix rates per
// 100 parts, the rate by shift in the spike and normal weeks, the SOP and the version in force, the
// training coverage per shift for that version (sop_training + roster), root causes, and past CAPAs
// on the same station, each with its status (open or closed from Jira's own status, read as the user).

import * as sqlDb from '../db/agentQueries.js';
import { action, workingDate } from './common.js';
import { agentJira } from '../jira/agentJira.js';
import { capaEvidence, capaKeyFrom, shiftRates } from './views.js';
import { coverageOf, findCapa, sopOf } from './capaData.js';

export async function getCapaEvidenceBody(payload, _ctx, db = sqlDb, when = workingDate, jira = null) {
  const found = await findCapa(db, capaKeyFrom(payload));
  if (!found.capa) return found;
  const { capa } = found;
  const { asOf, simDate } = await when();
  const sop = await sopOf(db, capa, asOf);
  const code = capa.defectCode && capa.defectCode !== 'QC_FAIL' ? capa.defectCode : null;
  const ids = [capa.stationId];
  const spikeEnd = capa.spikeEnd ?? capa.spikeStart;
  const [verdicts, proposals, trainingCoverage, spikeProd, spikeDef, baseProd, baseDef] = await Promise.all([
    db.verdictsOf(capa.issueKey),
    db.proposalsOf(capa.issueKey),
    coverageOf(db, capa, sop),
    capa.spikeStart ? db.productionTotals(ids, capa.spikeStart, spikeEnd) : [],
    capa.spikeStart && code ? db.defectTotals(ids, capa.spikeStart, spikeEnd) : [],
    capa.baselineStart ? db.productionTotals(ids, capa.baselineStart, capa.baselineEnd) : [],
    capa.baselineStart && code ? db.defectTotals(ids, capa.baselineStart, capa.baselineEnd) : [],
  ]);
  const pastCapas = sop.capas.filter((c) => c.stationId === capa.stationId && c.issueKey !== capa.issueKey && !['UNDONE', 'DELETED'].includes(c.stage));
  const jiraStatus = jira ? await jira.issueStatuses([capa.issueKey, ...pastCapas.map((c) => c.issueKey)]) : {};
  const visible = (v) => v.asOf <= asOf;
  return capaEvidence({
    capa,
    sopChanges: sop.own,
    verdicts: verdicts.filter(visible),
    proposals,
    sop,
    trainingCoverage,
    spikeShifts: shiftRates({ production: spikeProd, defects: spikeDef, code, stationId: capa.stationId }),
    baselineShifts: shiftRates({ production: baseProd, defects: baseDef, code, stationId: capa.stationId }),
    pastCapas,
    asOf,
    simDate,
    jiraStatus,
  });
}

export const getCapaEvidence = action('get-capa-evidence', (p, c) => getCapaEvidenceBody(p, c, sqlDb, workingDate, agentJira));
