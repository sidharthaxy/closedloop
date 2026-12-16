// Guided tour status: first visit, Later, Done, Skipped, restart.
import { describe, expect, it } from 'vitest';
import { TOUR, isClientStatus, nextTourStatus, tourView } from '../src/engine/tour.js';

/** One user's stored status, as user_prefs keeps it. */
function user() {
  let stored = null;
  return {
    visit() {
      const firstVisit = stored === null;
      if (firstVisit) stored = TOUR.NEW;
      return tourView(stored, firstVisit);
    },
    act(event) {
      const next = nextTourStatus(stored, event);
      if (next && isClientStatus(next)) stored = next;
      return tourView(stored, false);
    },
    get stored() { return stored; },
  };
}

describe('guided tour status', () => {
  it('opens the popover by itself on the first visit only', () => {
    const u = user();
    expect(u.visit()).toEqual({ status: 'NEW', autoOpen: true, dot: false });
    expect(u.visit()).toEqual({ status: 'NEW', autoOpen: false, dot: false });
  });

  it('Later leaves a dot until the tour is taken or skipped', () => {
    const u = user();
    u.visit();
    expect(u.act('later')).toMatchObject({ status: 'LATER', dot: true });
    expect(u.visit()).toEqual({ status: 'LATER', autoOpen: false, dot: true });
    expect(u.act('finish')).toMatchObject({ status: 'DONE', dot: false });
    const v = user();
    v.visit();
    v.act('later');
    expect(v.act('skip')).toMatchObject({ status: 'SKIPPED', dot: false });
  });

  it('Done and Skipped stay, and never bring the popover back by itself', () => {
    const u = user();
    u.visit();
    u.act('finish');
    expect(u.visit()).toEqual({ status: 'DONE', autoOpen: false, dot: false });
    expect(u.act('later')).toMatchObject({ status: 'DONE', dot: false }); // Later from the button changes nothing
  });

  it('the tour can be restarted from the button: finishing or skipping again is recorded', () => {
    const u = user();
    u.visit();
    u.act('skip');
    expect(u.stored).toBe('SKIPPED');
    expect(u.act('finish').status).toBe('DONE');
    expect(u.act('skip').status).toBe('SKIPPED');
  });

  it('the page can only write LATER, DONE or SKIPPED', () => {
    expect(nextTourStatus('NEW', 'reset')).toBeNull();
    expect(isClientStatus('NEW')).toBe(false);
    expect(['LATER', 'DONE', 'SKIPPED'].every(isClientStatus)).toBe(true);
  });
});
