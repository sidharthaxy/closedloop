// The date ClosedLoop works as of: settings.simDate while the Demo tab's time slider has set one,
// otherwise today (UTC). The daily trigger, verification and detection all use this, so the slider
// and the trigger run the same code.

import { getSetting, setSetting } from '../db/queries.js';

export const todayUtc = () => new Date().toISOString().slice(0, 10);
export const isIsoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(Date.parse(`${s}T00:00:00Z`)).toISOString().slice(0, 10) === s;

export async function getSimDate(get = getSetting) {
  const v = await get('simDate');
  return isIsoDate(v) ? v : null;
}

export async function getAsOf(get = getSetting) {
  return (await getSimDate(get)) ?? todayUtc();
}

export async function setSimDate(date) {
  await setSetting('simDate', date ?? '');
}
