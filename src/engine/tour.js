// Guided tour status per user (pure; stored in user_prefs by src/db/prefsQueries.js).
//   no row   first visit: the "New to ClosedLoop?" popover opens once by itself, and a NEW row is written
//   NEW      seen once; only the i button opens the popover again
//   LATER    "Later": a blue dot stays on the i button until the tour is taken or skipped
//   DONE     the tour was finished
//   SKIPPED  the tour was skipped (Skip tour or Esc)
// The i button can always start the tour again; finishing or skipping it sets DONE or SKIPPED.

export const TOUR = Object.freeze({ NEW: 'NEW', LATER: 'LATER', DONE: 'DONE', SKIPPED: 'SKIPPED' });

/** What the client may write. NEW is written only by the first visit itself. */
const CLIENT_STATUSES = new Set([TOUR.LATER, TOUR.DONE, TOUR.SKIPPED]);

/** Events from the page: 'later' | 'finish' | 'skip'. Returns the status to store, or null to keep it. */
export function nextTourStatus(current, event) {
  if (event === 'finish') return TOUR.DONE;
  if (event === 'skip') return TOUR.SKIPPED;
  // "Later" after the tour was taken or skipped (popover opened from the button) changes nothing.
  if (event === 'later') return current === TOUR.DONE || current === TOUR.SKIPPED ? null : TOUR.LATER;
  return null;
}

export function isClientStatus(status) {
  return CLIENT_STATUSES.has(status);
}

/**
 * What the page shows: { status, autoOpen, dot }.
 * stored: the stored status or null (no row); firstVisit: true when this read created the row.
 */
export function tourView(stored, firstVisit) {
  const status = stored ?? TOUR.NEW;
  return { status, autoOpen: Boolean(firstVisit), dot: status === TOUR.LATER };
}
