// The agent states whether a CAPA is open only from status in an action result, taken from Jira's
// status where it can be read. The demo's L2_S18 "operator error" CAPA is closed in Jira (Done) while
// ClosedLoop keeps checking it: it must never come back as open.
import { describe, expect, it } from 'vitest';
import { capaStatus } from '../src/lib/capaStatus.js';
import { capaEvidence, openSignals } from '../src/actions/views.js';
import { withCapas } from '../src/actions/rankStations.js';

const closedByPerson = {
  issueKey: 'CAPA-62', stationId: 's18', stationCode: 'L2_S18', shift: 'A', defectCode: 'MISSING_CLIP', stage: 'CLOSED_MANUAL',
  outcome: 'CLOSED_MANUAL', rootCauseCategory: 'OPERATOR_ERROR', effectiveDate: '2026-09-01', reopenCount: 0,
};
const open = { issueKey: 'CAPA-76', stationId: 's32', stationCode: 'L2_S32', shift: 'B', defectCode: 'TORQUE_LOW', stage: 'INVESTIGATE', reopenCount: 0 };
const DONE = { name: 'Done', category: 'done' };
const IN_PROGRESS = { name: 'In Progress', category: 'indeterminate' };

describe('capaStatus', () => {
  it('a CAPA a person closed as operator error is closed, with Jira status Done', () => {
    const s = capaStatus(closedByPerson, [], DONE);
    expect(s).toMatchObject({ isOpen: false, jiraStatus: 'Done', from: 'JIRA', stage: 'CLOSED', closedWithoutProof: true });
    expect(s.text).toMatch(/^Closed \(Jira status "Done"\) by a person without proof that the fix held, cause recorded as OPERATOR_ERROR\. ClosedLoop still checks/);
    expect(s.text).not.toMatch(/\bopen\b/i);
  });

  it('falls back to ClosedLoop\'s stage when Jira cannot be read: still closed', () => {
    expect(capaStatus(closedByPerson, [], null)).toMatchObject({ isOpen: false, from: 'CLOSEDLOOP', jiraStatus: null });
  });

  it('Jira wins: reopened in Jira means open', () => {
    expect(capaStatus(closedByPerson, [], IN_PROGRESS)).toMatchObject({ isOpen: true, jiraStatus: 'In Progress' });
  });

  it('an open CAPA says open with its stage; one fixed at day 90 says closed and proved', () => {
    expect(capaStatus(open, [], IN_PROGRESS).text).toBe('Open (Jira status "In Progress"), stage Detected.');
    expect(capaStatus({ ...open, stage: 'CLOSED', outcome: 'FIXED' }, [], DONE).text).toBe('Closed (Jira status "Done"): the data proved the fix held at day 90.');
  });
});

describe('the actions return the status', () => {
  it('get-capa-evidence: the CAPA and the past CAPAs on its station carry their status', () => {
    const e = capaEvidence({
      capa: { ...open, stationId: 's18', stationCode: 'L2_S18' }, sopChanges: [], verdicts: [], proposals: [], sop: { code: 'SOP-L2-S18', version: 3 },
      trainingCoverage: [], spikeShifts: [], baselineShifts: [], pastCapas: [closedByPerson], asOf: '2026-12-16', simDate: null,
      jiraStatus: { 'CAPA-76': IN_PROGRESS, 'CAPA-62': DONE },
    });
    expect(e.status).toMatchObject({ isOpen: true, jiraStatus: 'In Progress' });
    expect(e.pastCapasOnStation[0]).toMatchObject({ capaKey: 'CAPA-62', status: { isOpen: false, jiraStatus: 'Done', closedWithoutProof: true } });
  });

  it('get-capa-evidence for the closed CAPA itself: stage CLOSED, not "proving"', () => {
    const e = capaEvidence({
      capa: closedByPerson, sopChanges: [], verdicts: [], proposals: [], sop: { code: 'SOP-L2-S18', version: 3 },
      trainingCoverage: [], spikeShifts: [], baselineShifts: [], pastCapas: [], asOf: '2026-12-16', simDate: null, jiraStatus: { 'CAPA-62': DONE },
    });
    expect(e.status.isOpen).toBe(false);
    expect(e.stage.id).toBe('CLOSED');
  });

  it('rank-stations lists each station\'s CAPAs with status', () => {
    const ranked = { ranked: [{ rank: 1, station: 'L2_S32' }, { rank: 2, station: 'L2_S18' }] };
    const r = withCapas(ranked, [open, closedByPerson], { 'CAPA-76': IN_PROGRESS, 'CAPA-62': DONE });
    expect(r.ranked[1].capas).toEqual([expect.objectContaining({ capaKey: 'CAPA-62', status: expect.objectContaining({ isOpen: false, jiraStatus: 'Done' }) })]);
    expect(r.ranked[0].capas[0].status.isOpen).toBe(true);
    expect(r.capaStatusNote).toMatch(/only from status\.isOpen/);
  });

  it('get-open-signals never says "is open for it" about a closed CAPA', () => {
    const signal = { id: 'sig1', stationId: 's18', stationCode: 'L2_S18', shift: 'A', seriesCode: 'MISSING_CLIP', defectCode: 'MISSING_CLIP', weekStart: '2026-12-07', rate: 0.02, baselineRate: 0.004, parts: 1000, defects: 20, rules: ['R1'], status: 'ATTACHED', capaKey: 'CAPA-62' };
    const r = openSignals({ signals: [signal], capas: [closedByPerson], line: 'L2', asOf: '2026-12-16', jiraStatus: { 'CAPA-62': DONE } });
    expect(r.signals[0].meaning).toMatch(/^CAPA CAPA-62: Closed \(Jira status "Done"\)/);
    expect(r.signals[0].capaStatus.isOpen).toBe(false);
  });
});
