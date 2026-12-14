// Every handler named in manifest.yml is exported from here.

export { uiResolver } from './resolvers/ui.js';
export { jobRunner } from './jobs/jobRunner.js';
export { onLifecycle } from './jobs/lifecycle.js';
export { onDaily } from './jobs/daily.js';

// Rovo agent actions (M5): one handler per action module in manifest.yml.
export { getOpenSignals } from './actions/getOpenSignals.js';
export { rankStationsAction as rankStations } from './actions/rankStations.js';
export { getCapaEvidence } from './actions/getCapaEvidence.js';
export { getSopSteps } from './actions/getSopSteps.js';
export { proposeRootCause } from './actions/proposeRootCause.js';
export { draftSopChange } from './actions/draftSopChange.js';
export { createTrainingTasks } from './actions/createTrainingTasks.js';
export { draftShiftBrief } from './actions/draftShiftBrief.js';
export { getVerdict } from './actions/getVerdict.js';
export { getScorecard } from './actions/getScorecard.js';
