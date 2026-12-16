// Resolvers for "Load demo factory" and "Remove demo data" on the Demo tab (M8). Both run as the
// user who clicked: they check, create or delete the Confluence pages as that user, then queue the
// job that does the rest as the app (src/jobs/demoFactory.js).

import { userMessage } from '../lib/plainError.js';
import { randomUUID } from 'node:crypto';
import { deleteSetting, getSetting, insertSettingIfMissing, setSetting } from '../db/queries.js';
import { loadStations } from '../db/importQueries.js';
import { demoAuditPages, demoBriefPages, demoCapaKeys, demoRowCount } from '../db/demoQueries.js';
import { countSqlRequests } from '../db/sqlCount.js';
import { buildDemoFactory, SOP_PAGES, sopPageStorage } from '../demo/factory.js';
import { sopCodeForStation } from '../confluence/sopTable.js';
import { qmsSpace, sopClient } from '../confluence/sop.js';
import { agentJira } from '../jira/agentJira.js';
import { enqueueJob } from '../jobs/jobRunner.js';
import { DEMO_LOCK_KEY, DEMO_STATE_KEY, LOAD_PHASES, readDemoState } from '../jobs/demoFactory.js';
import { loadConfig } from '../jobs/detect.js';
import { getSimDate, todayUtc } from '../lib/asOf.js';

const STALE_MS = 30 * 60_000; // a load that has not moved for 30 minutes stopped (Remove is allowed)
const list = (xs) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

export function defineDemoResolvers(resolver, { pendingMigrations }) {
  resolver.define('loadDemoFactory', async ({ context }) => {
    const sqlCount = countSqlRequests();
    const pending = await pendingMigrations();
    if (pending.length) {
      await enqueueJob('setup', { reason: 'demo' });
      return { needsSetup: true, pending };
    }
    const cfg = await loadConfig();
    if (!cfg.projectKey || !cfg.issueTypeId) return { error: 'Run Setup first: the demo factory opens CAPAs in the CAPA project.' };
    const space = await qmsSpace();
    if (!space?.sopsPageId) return { error: 'Run Setup first: the demo factory adds SOP pages under SOPs in the QMS space.' };
    if (await getSimDate()) return { error: 'Go back to today first (the Today button under the slider): the demo factory is built around today.' };

    // One demo at a time: the lock holds the batch id from here until Remove has finished.
    const batchId = randomUUID();
    await insertSettingIfMissing(DEMO_LOCK_KEY, batchId);
    if ((await getSetting(DEMO_LOCK_KEY)) !== batchId) {
      const state = await readDemoState();
      if (state?.status === 'REMOVING') return { error: 'Demo data is being removed. Load it again when that has finished.' };
      return { error: 'The demo factory is already loaded. Remove demo data first to load it again.' };
    }
    const refuse = async (error) => {
      await deleteSetting(DEMO_LOCK_KEY);
      return { error };
    };
    if (await demoRowCount()) return refuse('Demo data from an earlier load is still here. Click Remove demo data first.');

    // Never write over data or pages ClosedLoop did not create for the demo.
    const today = todayUtc();
    const f = buildDemoFactory(today);
    const taken = (await loadStations()).filter((s) => f.stations.includes(s.code)).map((s) => s.code).sort();
    if (taken.length) {
      return refuse(`Line data for ${list(taken)} is already here from an import. ClosedLoop never writes over it: undo that import on the Data tab, then load the demo factory.`);
    }
    const stations = Object.keys(SOP_PAGES);
    for (const station of stations) {
      const hit = await sopClient.findSopPage(space.spaceId, sopCodeForStation(station));
      if (hit) return refuse(`"${hit.title}" is already in the ${space.spaceKey} space. ClosedLoop does not change pages it did not create: rename or move it, then load the demo factory.`);
    }

    const pages = [];
    try {
      for (const station of stations) {
        const page = await sopClient.createPage({ spaceId: space.spaceId, parentId: space.sopsPageId, title: SOP_PAGES[station].title, storage: sopPageStorage(station) });
        pages.push({ station, id: String(page.id), title: SOP_PAGES[station].title });
      }
    } catch (e) {
      for (const p of pages) await sopClient.deleteDemoPage(p.id).catch(() => null);
      // A 404 on the very first page means the "SOPs" parent Setup recorded is gone; Setup recreates it.
      if (e.status === 404 && !pages.length) {
        return refuse(`The "SOPs" page in the ${space.spaceKey} space is gone (moved, deleted or in the trash). Run Setup again on the Setup tab to recreate it, then load the demo factory.`);
      }
      return refuse(`Could not create the SOP pages in ${space.spaceKey}. ${userMessage(e, 'creating the SOP pages')}`);
    }

    let displayName = null;
    try { displayName = (await agentJira.myself()).displayName ?? null; } catch (e) { displayName = null; }
    const state = {
      batchId, status: 'QUEUED', today, startedAt: new Date().toISOString(), finishedAt: null, message: '',
      pages, capas: [], warnings: [],
      steps: LOAD_PHASES.map((p) => ({ ...p, status: p.id === 'pages' ? 'DONE' : 'WAITING', detail: p.id === 'pages' ? `${pages.map((x) => x.title).join(', ')}` : null })),
    };
    state.sql = { resolver: sqlCount() + 1 };
    await setSetting(DEMO_STATE_KEY, JSON.stringify(state));
    await enqueueJob('demoLoad', { batchId, phase: 'import', accountId: context?.accountId ?? null, displayName });
    return { queued: true, batchId };
  });

  resolver.define('removeDemoData', async () => {
    const sqlCount = countSqlRequests();
    const pending = await pendingMigrations();
    if (pending.length) return { error: 'The database is being updated first; try again in a minute.' };
    const state = await readDemoState();
    const batchId = (await getSetting(DEMO_LOCK_KEY)) ?? state?.batchId ?? null;
    if (!batchId && !(await demoRowCount())) return { error: 'There is no demo data to remove.' };
    const moving = state && ['QUEUED', 'RUNNING'].includes(state.status) && Date.now() - Date.parse(state.startedAt ?? 0) < STALE_MS;
    if (moving) return { error: 'The demo factory is still loading. Remove it when the load has finished.' };
    if (state?.status === 'REMOVING' && Date.now() - Date.parse(state.removeStartedAt ?? 0) < STALE_MS) return { error: 'Demo data is already being removed.' };

    // Confluence pages ClosedLoop created for the demo, deleted as you: the SOP pages (with the
    // versions published on them), the shift briefs and the audit packs of demo CAPAs.
    const id = batchId ?? 'none';
    const keys = await demoCapaKeys(id);
    const briefs = await demoBriefPages(id, keys);
    const audits = await demoAuditPages(id, keys);
    const pageIds = [...new Set([...(state?.pages ?? []).map((p) => p.id), ...briefs, ...audits])];
    const pageResults = [];
    for (const pid of pageIds) {
      try {
        pageResults.push(await sopClient.deleteDemoPage(pid));
      } catch (e) {
        console.error(`[demo] page ${pid}: ${e?.message}`);
        pageResults.push(`error: ${userMessage(e, 'deleting a demo page')}`);
      }
    }
    const removedPages = pageResults.filter((r) => r === 'purged' || r === 'trashed').length;
    const pageErrors = pageResults.filter((r) => r.startsWith('error'));
    const next = {
      ...(state ?? { batchId: id, steps: [] }), batchId: id, status: 'REMOVING', removeStartedAt: new Date().toISOString(),
      removedPages, pagesInTrash: pageResults.filter((r) => r === 'trashed').length, pageErrors,
    };
    next.removeResolverSql = sqlCount() + 2;
    await setSetting(DEMO_STATE_KEY, JSON.stringify(next));
    await enqueueJob('demoRemove', { batchId: id });
    return { queued: true, removedPages, pageErrors };
  });
}

/** The demo state for the Demo tab, without anything personal. */
export function publicDemoState(state) {
  if (!state) return null;
  const {
    batchId, status, phase, steps, message, warnings, storyKey, operatorErrorKey, capas, startedAt, finishedAt, today,
    sqlTotal, sql, removeSql, removeResolverSql, removed, removedPages, pagesInTrash, pageErrors, pages, ml, counts,
  } = state;
  return {
    batchId, status, phase, steps, message, warnings, storyKey, operatorErrorKey, capas, startedAt, finishedAt, today,
    sqlTotal, sql, removeSql, removeResolverSql, removed, removedPages, pagesInTrash, pageErrors, pages, ml, counts,
  };
}
