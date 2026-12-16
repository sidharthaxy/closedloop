// Dev only: "Remove test leftovers". Earlier milestone tests (M4 import, M5 agent fixture, M7 line L9
// fixture) left CAPA issues and rows that are not tagged demo, so "Remove demo data" keeps them.
// The same rules as Remove demo data: only what ClosedLoop created, Jira issues deleted (closed with
// a comment if Jira refuses), child rows first. Never a demo row or a demo issue. plan() lists
// everything first; remove() deletes exactly what plan() listed.

const jqlKey = (k) => (/^[A-Z][A-Z0-9_]+$/.test(k) ? k : null);

/**
 * deps: { db: { leftoverInventory, demoCapaKeys, demoTaskKeys }, jira: { issueKeysInProject }, projectKey, batchId }
 * Returns { issues: [{ key, summary, type, status }], capas, stations, imports, rows }.
 */
export async function planLeftovers(deps) {
  const inv = await deps.db.leftoverInventory();
  const demoCapas = await deps.db.demoCapaKeys(deps.batchId ?? '');
  const demo = new Set([...demoCapas, ...(await deps.db.demoTaskKeys(deps.batchId ?? '', demoCapas))]);
  const project = jqlKey(deps.projectKey);
  const issues = project ? (await deps.jira.issuesInProject(project)).filter((i) => !demo.has(i.key)) : [];
  return {
    issues,
    capas: inv.capas.filter((c) => !demo.has(c.key)),
    stations: [...inv.stations, ...(inv.preBatch?.stations ?? []).filter((s) => !inv.stations.some((x) => x.id === s.id))],
    imports: inv.imports,
    preBatch: inv.preBatch ?? { imports: [], stations: [], production: 0, defects: 0 },
    rows: inv.rows,
  };
}

export async function removeLeftovers(plan, deps) {
  const out = { deleted: [], closed: [], errors: [] };
  for (const { key } of plan.issues) {
    try {
      await deps.jira.deleteIssue(key);
      out.deleted.push(key);
    } catch (e) {
      try {
        await deps.jira.addComment(key, deps.comment(String(e.message).slice(0, 200)));
        await deps.jira.transitionToCategory(key, 'done');
        out.closed.push(key);
      } catch (e2) {
        out.errors.push(`${key}: ${String(e2.message).slice(0, 200)}`);
      }
    }
  }
  const rows = await deps.db.deleteLeftovers({
    capaKeys: plan.capas.map((c) => c.key),
    stationIds: plan.stations.map((s) => s.id),
    importIds: plan.imports.map((i) => i.id),
    preBatchImportIds: (plan.preBatch?.imports ?? []).map((i) => i.id),
    preBatchRows: (plan.preBatch?.production ?? 0) + (plan.preBatch?.defects ?? 0) > 0,
  });
  return { ...out, rows };
}
