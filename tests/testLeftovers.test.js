// Dev-only "Remove test leftovers": lists then deletes only non-demo leftovers, the Remove-demo way.
import { describe, expect, it } from 'vitest';
import { planLeftovers, removeLeftovers } from '../src/dev/testLeftovers.js';

function deps({ deleteFails = [] } = {}) {
  const log = [];
  return {
    log,
    projectKey: 'CAPA',
    batchId: 'b1',
    comment: (why) => ({ why }),
    db: {
      async leftoverInventory() {
        return {
          capas: [{ key: 'CAPA-2', station: 'L9_S1', stage: 'CLOSED' }, { key: 'CAPA-30', station: 'L2_S32', stage: 'VERIFY' }],
          taskKeys: [], stations: [{ id: 's9', code: 'L9_S1' }], imports: [{ id: 'i1', file: 'm4_production.csv' }],
          rows: { verdicts: 3, training: 2, sop_changes: 1, root_cause_proposals: 0 },
        };
      },
      async demoCapaKeys() { return ['CAPA-30']; },
      async demoTaskKeys() { return ['CAPA-31']; },
      async deleteLeftovers(x) { log.push(['rows', x]); return { capas: x.capaKeys.length }; },
    },
    jira: {
      async issuesInProject(p) {
        log.push(['search', p]);
        return ['CAPA-1', 'CAPA-2', 'CAPA-30', 'CAPA-31'].map((key) => ({ key, summary: '', type: 'CAPA', status: 'Done' }));
      },
      async deleteIssue(k) { if (deleteFails.includes(k)) throw new Error('403 no permission'); log.push(['delete', k]); },
      async addComment(k, body) { log.push(['comment', k, body.why]); },
      async transitionToCategory(k, c) { log.push(['move', k, c]); },
    },
  };
}

describe('test leftovers (dev only)', () => {
  it('lists non-demo issues and rows, never a demo CAPA or its training task', async () => {
    const d = deps();
    const plan = await planLeftovers(d);
    expect(plan.issues.map((i) => i.key)).toEqual(['CAPA-1', 'CAPA-2']);
    expect(plan.capas.map((c) => c.key)).toEqual(['CAPA-2']);
    expect(d.log.filter((x) => x[0] === 'delete')).toEqual([]);
  });

  it('removes exactly the plan: deletes issues, closes with a comment when Jira refuses, then the rows', async () => {
    const d = deps({ deleteFails: ['CAPA-2'] });
    const r = await removeLeftovers(await planLeftovers(d), d);
    expect(r).toMatchObject({ deleted: ['CAPA-1'], closed: ['CAPA-2'], errors: [] });
    expect(d.log).toContainEqual(['comment', 'CAPA-2', '403 no permission']);
    expect(d.log).toContainEqual(['move', 'CAPA-2', 'done']);
    expect(d.log.at(-1)).toEqual(['rows', { capaKeys: ['CAPA-2'], stationIds: ['s9'], importIds: ['i1'], preBatchImportIds: [], preBatchRows: false }]);
  });

  it('never searches Jira with a project key that is not a plain key', async () => {
    const d = { ...deps(), projectKey: 'CAPA OR project = X' };
    expect((await planLeftovers(d)).issues).toEqual([]);
    expect(d.log.find((x) => x[0] === 'search')).toBeUndefined();
  });
});

describe('test leftovers: imports from before batch tracking', () => {
  it('lists them with their stations and removes their rows and import records', async () => {
    const d = deps();
    const inv = await d.db.leftoverInventory();
    d.db.leftoverInventory = async () => ({
      ...inv,
      preBatch: { imports: [{ id: 'p1', file: 'line_data_5000.csv', rows: 5000 }], stations: [{ id: 's9', code: 'L9_S1' }, { id: 's1', code: 'L1_S1' }], production: 5000, defects: 0 },
    });
    const plan = await planLeftovers(d);
    expect(plan.stations.map((s) => s.code)).toEqual(['L9_S1', 'L1_S1']); // no duplicate s9
    await removeLeftovers(plan, d);
    const rows = d.log.find((x) => x[0] === 'rows')[1];
    expect(rows).toMatchObject({ preBatchImportIds: ['p1'], preBatchRows: true, stationIds: ['s9', 's1'] });
  });

  it('touches no rows when there are none', async () => {
    const d = deps();
    await removeLeftovers(await planLeftovers(d), d);
    expect(d.log.find((x) => x[0] === 'rows')[1]).toMatchObject({ preBatchImportIds: [], preBatchRows: false });
  });
});
