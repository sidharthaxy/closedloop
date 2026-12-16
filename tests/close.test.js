import { describe, expect, it } from 'vitest';
import { closeCapa, closeView } from '../src/capa/close.js';
import { backfillFixedClosures, writePendingAuditPacks } from '../src/capa/auditPack.js';
import { auditPackStorage, auditPackTitle } from '../src/confluence/auditPack.js';
import { flagUnprovenClosures } from '../src/jobs/unproven.js';

const CAPA = {
  issueKey: 'CAPA-39', stationId: 's32', stationCode: 'L2_S32', shift: 'B', defectCode: 'TORQUE_LOW', stage: 'VERIFY', reopenCount: 0,
  baselineStart: '2026-10-05', baselineEnd: '2026-11-23', n0: 16000, x0: 80, spikeStart: '2026-11-30', spikeEnd: '2026-11-30', spikeN: 2000, spikeX: 52,
  rootCauseCategory: null, systemicCause: null, batchId: 'b1', demo: true,
};
const METHOD = { id: 'p1', round: 0, category: 'METHOD', systemicCause: 'Step 4 of SOP-L2-S32 v4 gives no torque value, only a click.' };
const REASON = 'Station L2_S32 was removed from the line, so no more parts can be measured.';

function fakes({ capa = CAPA, proposals = [METHOD], verdicts = [], admin = true, refuse = false } = {}) {
  const log = [];
  const rows = [];
  let property = {};
  const db = {
    getCapa: async () => capa,
    verdictsOf: async () => verdicts,
    proposalsOf: async () => proposals,
    insertClosure: async (r) => { rows.push({ ...r, status: 'PENDING', pageId: null }); log.push(['insertClosure', r.basis]); },
    deleteClosure: async (id) => { rows.splice(rows.findIndex((r) => r.id === id), 1); log.push(['deleteClosure']); },
    updateCapa: async (k, f) => log.push(['updateCapa', f.stage]),
    closuresOf: async () => rows,
    claimAuditPack: async (id) => { const r = rows.find((x) => x.id === id); if (!r || r.status === 'DONE') return false; r.status = 'WRITING'; return true; },
    setAuditPage: async (id, f) => { Object.assign(rows.find((x) => x.id === id), f); log.push(['setAuditPage', f.status]); },
    pendingAuditPacks: async () => rows.filter((r) => ['PENDING', 'FAILED'].includes(r.status)),
    allSopChanges: async () => [{ capaKey: 'CAPA-39', status: 'APPROVED', sopCode: 'SOP-L2-S32', baseVersion: 1, newVersion: 5, stepNo: 4, beforeText: 'Run until it clicks.', afterText: 'Run until it clicks at 25 ± 2 N·m.', publishedOn: '2026-12-15', decidedBy: 'acc-approver' }],
    activeRosterByShift: async () => new Map([['B', ['OP-232201', 'OP-232202']]]),
    trainingOnVersion: async () => [{ operatorId: 'OP-232201', completedOn: '2026-12-15' }, { operatorId: 'OP-999999', completedOn: '2026-12-15' }],
  };
  const jira = {
    isProjectAdmin: async () => admin,
    mergeProperty: async (k, f) => { property = { ...property, ...f }; log.push(['mergeProperty', Object.keys(f).join(',')]); },
    transitionToCategory: async () => {
      log.push(['transition', property.closure?.basis ?? null]);
      if (refuse) throw new Error('validator said no');
      return 'moved';
    },
    addComment: async (k, body) => log.push(['comment', JSON.stringify(body).slice(0, 80)]),
  };
  const pages = [];
  const confluence = {
    findPageByTitle: async (sid, title) => pages.find((p) => p.title === title) ?? null,
    createPage: async (p) => { const page = { id: String(900 + pages.length), ...p }; pages.push(page); return page; },
  };
  const deps = {
    db, jira, confluence, config: async () => ({ projectKey: 'CAPA' }), when: async () => ({ asOf: '2027-02-01', simDate: '2027-02-01' }),
    space: async () => ({ spaceId: '1', spaceKey: 'QMS', auditPacksPageId: '77' }), now: () => 0,
  };
  return { deps, log, rows, pages, property: () => property };
}

describe('closing a CAPA from the panel', () => {
  it('refuses "operator error" alone and writes nothing', async () => {
    const f = fakes({ capa: { ...CAPA, rootCauseCategory: 'OPERATOR_ERROR' }, proposals: [] });
    const r = await closeCapa({ capaKey: 'CAPA-39', accountId: 'acc-m', reason: REASON }, f.deps);
    expect(r).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    expect(r.message).toMatch(/only blames a person/);
    expect(f.log).toEqual([]);
  });

  it('a manager close records the decision, sets the property before the move, comments and writes a marked audit pack', async () => {
    const f = fakes();
    const r = await closeCapa({ capaKey: 'CAPA-39', accountId: 'acc-m', reason: REASON }, f.deps);
    expect(r).toMatchObject({ ok: true, basis: 'MANAGER' });
    expect(r.auditPack.url).toBe('/wiki/spaces/QMS/pages/900');
    expect(f.log.map((x) => x[0])).toEqual(['insertClosure', 'mergeProperty', 'transition', 'updateCapa', 'mergeProperty', 'comment', 'setAuditPage']);
    expect(f.log.find((x) => x[0] === 'transition')[1]).toBe('MANAGER');
    expect(f.property().closure).toMatchObject({ basis: 'MANAGER', systemic: true, round: 0, reason: REASON, by: 'acc-m' });
    expect(f.rows[0]).toMatchObject({ basis: 'MANAGER', simulated: true, status: 'DONE', demo: true });
    expect(f.pages[0].title).toBe('Audit pack · CAPA-39 · Line 2 · Station 32, shift B, Torque low · closed without proof');
    expect(f.pages[0].parentId).toBe('77');
    const html = f.pages[0].storage;
    expect(html.indexOf('Closed without proof')).toBeLessThan(html.indexOf('The spike and the baseline'));
    expect(html).toContain('ac:name="warning"');
    expect(html).toContain('ri:account-id="acc-m"');
    // SOP version before is the label (v4), not the Confluence page revision the draft came from (1).
    expect(html).toMatch(/>v4</);
    expect(html).not.toMatch(/>v1</);
    // Training records of the CAPA's own shift only, by operator id.
    expect(html).toContain('OP-232201');
    expect(html).not.toContain('OP-999999');
  });

  it('when Jira refuses the move, keeps nothing of the decision', async () => {
    const f = fakes({ refuse: true });
    const r = await closeCapa({ capaKey: 'CAPA-39', accountId: 'acc-m', reason: REASON }, f.deps);
    expect(r).toMatchObject({ ok: false, code: 'JIRA_REFUSED' });
    expect(f.rows).toEqual([]);
    expect(f.property().closure).toBeNull();
    expect(f.log.some((x) => x[0] === 'updateCapa' || x[0] === 'comment')).toBe(false);
  });

  it('a non-manager sees why, and a FIXED CAPA just moves to Done', async () => {
    const nm = fakes({ admin: false });
    expect((await closeView({ capaKey: 'CAPA-39', accountId: 'acc-x' }, nm.deps)).problems.join(' ')).toMatch(/project or Jira administrator/);
    const fixed = fakes({ verdicts: [{ checkpoint: 90, verdict: 'FIXED', asOf: '2027-03-15' }] });
    expect(await closeCapa({ capaKey: 'CAPA-39', accountId: 'acc-x', reason: '' }, fixed.deps)).toMatchObject({ ok: true, basis: 'FIXED' });
    expect(fixed.rows).toEqual([]);
  });
});

describe('audit packs', () => {
  it('a FIXED pack says so at the top, lists every verdict and adopts a page written before', async () => {
    const f = fakes({ verdicts: [
      { checkpoint: 30, asOf: '2027-01-14', effectiveDate: '2026-12-15', n1: 8000, x1: 30, p1: 0.00375, upper95: 0.0053, pValue: 0.9, verdict: 'HOLDING', simulated: true },
      { checkpoint: 90, asOf: '2027-03-15', effectiveDate: '2026-12-15', n1: 24000, x1: 100, p1: 0.0041, upper95: 0.0049, pValue: 0.9, verdict: 'FIXED', simulated: true },
    ] });
    f.rows.push({ id: 'fixed-CAPA-39-0', capaKey: 'CAPA-39', round: 0, basis: 'FIXED', decidedOn: '2027-03-15', status: 'PENDING', causeCategory: 'METHOD', systemicCause: METHOD.systemicCause });
    const out = await writePendingAuditPacks({}, f.deps);
    expect(out.written).toEqual(['CAPA-39']);
    const html = f.pages[0].storage;
    expect(html).toContain('ac:name="info"');
    expect(html).not.toContain('Closed without proof');
    expect(html).toMatch(/Holding.*Fixed/s);
    expect(html).toContain('0.50 per 100 parts');
    // A second write of the same pack (say a resolver timed out after Confluence made the page) adopts it.
    f.rows[0].status = 'FAILED';
    await writePendingAuditPacks({}, f.deps);
    expect(f.pages).toHaveLength(1);
    expect(auditPackTitle({ capaKey: 'CAPA-1', stationCode: 'L1_S1', shift: 'A', defectCode: null, round: 1, basis: 'FIXED' })).toBe('Audit pack · CAPA-1 · Line 1 · Station 1, shift A, Failed QC · round 2');
  });

  it('never names people: no display names, only account mentions and operator ids', () => {
    const html = auditPackStorage({
      capaKey: 'CAPA-2', stationCode: 'L1_S1', shift: 'A', defectCode: 'X', round: 0, basis: 'MANAGER', decidedOn: '2027-01-01', decidedBy: 'acc-1',
      reason: REASON, baseline: {}, spike: {}, cause: null, sopChanges: [], training: [], verdicts: [],
    });
    expect(html).toContain('<ri:user ri:account-id="acc-1" />');
    expect(html).toContain('No verdict yet');
  });
});

describe('the daily closed-without-proof check', () => {
  it('flags each unproven Done CAPA once per round, with a comment and the property', async () => {
    const comments = [];
    const props = [];
    const flags = new Map();
    const deps = {
      loadConfig: async () => ({ projectKey: 'CAPA', issueTypeId: '10205' }),
      jira: {
        doneCapaKeys: async () => [{ key: 'CAPA-36' }, { key: 'CAPA-33' }],
        addComment: async (k, b) => comments.push([k, JSON.stringify(b)]),
        mergeProperty: async (k, f) => props.push([k, f]),
      },
      db: {
        loadCapas: async () => [{ issueKey: 'CAPA-36', stage: 'CLOSED_MANUAL', reopenCount: 0 }, { issueKey: 'CAPA-33', stage: 'CLOSED', reopenCount: 0 }],
        allVerdicts: async () => [{ capaKey: 'CAPA-33', checkpoint: 90, verdict: 'FIXED', asOf: '2026-12-01' }],
        allClosures: async () => [],
        unprovenFlags: async () => flags,
        markUnprovenFlagged: async (k, r) => flags.set(k, r),
      },
      getSetting: async () => null, setSetting: async () => null,
    };
    expect(await flagUnprovenClosures('2026-12-15', deps)).toEqual(['CAPA-36']);
    expect(comments[0][1]).toMatch(/Closed without proof/);
    expect(props[0]).toEqual(['CAPA-36', { unproven: { flaggedOn: '2026-12-15', round: 0 } }]);
    expect(await flagUnprovenClosures('2026-12-16', deps)).toEqual([]);
    expect(comments).toHaveLength(1);
  });
});

describe('audit packs for FIXED closes made before M9', () => {
  it('records a closure for each CLOSED/FIXED CAPA without one, dated by its FIXED verdict, once', async () => {
    const rows = [{ capaKey: 'CAPA-2', round: 0, basis: 'FIXED' }];
    const db = {
      loadCapas: async () => [
        { issueKey: 'CAPA-1', stage: 'CLOSED', outcome: 'FIXED', reopenCount: 0, demo: true },
        { issueKey: 'CAPA-2', stage: 'CLOSED', outcome: 'FIXED', reopenCount: 0 },
        { issueKey: 'CAPA-3', stage: 'VERIFY', outcome: null, reopenCount: 0 },
      ],
      allClosures: async () => rows,
      verdictsOf: async () => [{ checkpoint: 90, verdict: 'FIXED', asOf: '2026-09-27', simulated: false }],
      proposalsOf: async () => [],
      insertClosure: async (r) => rows.push(r),
    };
    expect(await backfillFixedClosures({ db })).toEqual(['CAPA-1']);
    expect(rows[1]).toMatchObject({ id: 'fixed-CAPA-1-0', basis: 'FIXED', decidedOn: '2026-09-27', simulated: false, demo: true });
    expect(await backfillFixedClosures({ db })).toEqual([]);
  });
});
