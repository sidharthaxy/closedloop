// A CAPA's status for the agent: open or closed is taken from Jira's own status (as the user sees it)
// when it can be read, otherwise from ClosedLoop's stored stage. The agent states open/closed only
// from this. A CAPA a person closed without proof (CLOSED_MANUAL, e.g. "operator error") is closed in
// Jira, but ClosedLoop keeps checking it at day 30/60/90 and reopens it if the defect comes back.

import { problemStage } from './present.js';

const STAGE_TEXT = {
  DETECTED: 'Detected', INVESTIGATING: 'Investigating', FIXING: 'Fixing', PROVING: 'Proving', CLOSED: 'Closed', MANAGER: 'Needs a manager',
};

/**
 * @param capa       capas row
 * @param sopChanges this CAPA's SOP changes (for the stage)
 * @param jira       { name, category: 'new'|'indeterminate'|'done' } or null when unknown
 */
export function capaStatus(capa, sopChanges = [], jira = null) {
  const stage = problemStage(capa, sopChanges) ?? 'CLOSED';
  const storedClosed = ['CLOSED', 'CLOSED_MANUAL', 'UNDONE', 'DELETED'].includes(capa.stage);
  const isOpen = jira ? jira.category !== 'done' : !storedClosed;
  const closedByPerson = capa.stage === 'CLOSED_MANUAL';
  let text;
  if (!isOpen && closedByPerson) {
    text = `Closed${jira ? ` (Jira status "${jira.name}")` : ''} by a person without proof that the fix held`
      + `${capa.rootCauseCategory ? `, cause recorded as ${capa.rootCauseCategory}` : ''}. ClosedLoop still checks its data at day 30, 60 and 90 and reopens it if the defect comes back.`;
  } else if (!isOpen) {
    text = `Closed${jira ? ` (Jira status "${jira.name}")` : ''}${capa.outcome === 'FIXED' ? ': the data proved the fix held at day 90' : ''}.`;
  } else {
    text = `Open${jira ? ` (Jira status "${jira.name}")` : ''}, stage ${STAGE_TEXT[stage] ?? stage}.`;
  }
  return {
    isOpen,
    jiraStatus: jira?.name ?? null,
    from: jira ? 'JIRA' : 'CLOSEDLOOP',
    stage: closedByPerson && !isOpen ? 'CLOSED' : stage,
    closedWithoutProof: closedByPerson && !isOpen,
    text,
  };
}
