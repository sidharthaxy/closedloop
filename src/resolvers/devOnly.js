// Resolvers that exist for testing on the development site only. Each refuses outside the
// DEVELOPMENT environment (the Demo tab's DevTools buttons call them; the tab renders DevTools only
// when getAppState says isDev). tests/devOnly.test.js invokes each one as production.

import { getAppContext } from '@forge/api';

export const DEV_ONLY_RESOLVERS = [
  'loadM7Fixture', 'loadAgentFixture', 'runDailyNow', 'getDetectionRun', 'planTestLeftovers', 'removeTestLeftovers',
  'runDetection', 'runVerification',
];

export const DEV_ONLY_REFUSAL = 'This exists only in the development environment.';

/** True only when Forge says this is the DEVELOPMENT environment; any doubt is "not development". */
export function isDev() {
  try {
    return getAppContext().environmentType === 'DEVELOPMENT';
  } catch (e) {
    return false;
  }
}
