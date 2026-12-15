// ClosedLoop's own CAPA workflow, as the body of POST /rest/api/3/workflows/create. Pure.
//
// Why ClosedLoop makes its own workflow: the business template Setup creates the project from
// (jira-core-simplified-task-tracking) now has only To Do and Done, and Atlassian can change a
// template's workflow at any time. A workflow Setup creates itself always has what ClosedLoop needs:
//   - To Do, In Progress and Done, each reachable from any status (GLOBAL transitions), so approval
//     (To Do -> In Progress), a day-60 reopen (Done -> In Progress) and a FIXED close (-> Done) work;
//   - Done sets the resolution; To Do and In Progress clear it, so a reopened CAPA is Unresolved.
// The rules are the same `system:update-field` post functions Atlassian's own templates use
// (read from a template workflow with POST /rest/api/3/workflows on the dev site, 15 Dec 2026).

export const CATEGORIES = { todo: 'TODO', doing: 'IN_PROGRESS', done: 'DONE' };
export const STATUS_NAMES = { todo: 'To Do', doing: 'In Progress', done: 'Done' };

const setResolution = (id) => ({ ruleKey: 'system:update-field', parameters: { field: 'resolution', value: String(id), mode: 'replace' } });
const clearResolution = () => ({ ruleKey: 'system:update-field', parameters: { field: 'resolution', value: '', mode: '' } });

/**
 * Picks the site's global statuses To Do / In Progress / Done (exact name and category) to reuse,
 * from GET /rest/api/3/statuses/search values. Returns { todo, doing, done }: a status id or null
 * (null: the workflow creates a new status of that name).
 */
export function pickStatuses(statuses) {
  const pick = (key) => (statuses ?? []).find((s) => s.name === STATUS_NAMES[key]
    && s.statusCategory === CATEGORIES[key] && (s.scope?.type ?? 'GLOBAL') === 'GLOBAL')?.id ?? null;
  return { todo: pick('todo'), doing: pick('doing'), done: pick('done') };
}

/** The resolution Done sets: "Done" if the site has it, else the default one, else the first. */
export function pickResolution(resolutions) {
  const list = resolutions ?? [];
  return (list.find((r) => r.name === 'Done') ?? list.find((r) => r.isDefault) ?? list[0])?.id ?? null;
}

/** POST /rest/api/3/workflows/create body for one global workflow named `name`. */
export function workflowCreateBody({ name, description, statusIds = {}, resolutionId }) {
  const ref = (key) => (statusIds[key] ? String(statusIds[key]) : `closedloop-${key}`);
  const statuses = Object.keys(CATEGORIES).map((key) => ({
    ...(statusIds[key] ? { id: String(statusIds[key]) } : {}),
    name: STATUS_NAMES[key],
    statusCategory: CATEGORIES[key],
    statusReference: ref(key),
    description: '',
  }));
  const global = (id, key, actions) => ({
    id, name: STATUS_NAMES[key], description: '', type: 'GLOBAL', toStatusReference: ref(key),
    links: [], actions, validators: [], triggers: [], properties: {},
  });
  return {
    scope: { type: 'GLOBAL' },
    statuses,
    workflows: [{
      name,
      description,
      statuses: Object.keys(CATEGORIES).map((key, i) => ({ statusReference: ref(key), properties: {}, layout: { x: 120 + 200 * i, y: 0 } })),
      transitions: [
        { id: '1', name: 'Create', description: '', type: 'INITIAL', toStatusReference: ref('todo'), links: [], actions: [], validators: [], triggers: [], properties: {} },
        global('11', 'todo', [clearResolution()]),
        global('21', 'doing', [clearResolution()]),
        global('31', 'done', resolutionId ? [setResolution(resolutionId)] : []),
      ],
    }],
  };
}

// ---------- M9: the "proof or systemic cause" validator on every transition into Done ----------

export const CLOSE_RULE_MODULE = 'capa-close-rule';
export const EXPRESSION_VALIDATOR = 'forge:expression-validator';

/** The rule's key in a workflow: ari:cloud:ecosystem::extension/{appId}/{environmentId}/static/{moduleKey}. */
export const closeRuleKey = ({ appId, environmentId }) => `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/${CLOSE_RULE_MODULE}`;

const parseConfig = (s) => { try { return JSON.parse(s ?? 'null'); } catch (e) { return null; } };

/** Is this rule ClosedLoop's close rule (any environment of this app)? */
const isCloseRule = (r, appId) => r?.ruleKey === EXPRESSION_VALIDATOR
  && String(r.parameters?.key ?? '').endsWith(`/static/${CLOSE_RULE_MODULE}`)
  && (!appId || String(r.parameters?.key ?? '').includes(`/${appId}/`));

/** Transitions of `workflow` that end in a Done-category status. */
export function doneTransitions(workflow, statuses) {
  const categories = new Map((statuses ?? []).map((s) => [s.statusReference ?? s.id, s.statusCategory]));
  return (workflow.transitions ?? []).filter((t) => categories.get(t.toStatusReference) === 'DONE');
}

/**
 * Does every transition into Done carry the close rule with this key and config?
 * Returns { ok, missing: [transition names], stale: [transition names whose rule has another key/config] }.
 */
export function checkCloseRule(workflow, statuses, { key, config }) {
  const missing = [];
  const stale = [];
  for (const t of doneTransitions(workflow, statuses)) {
    const rule = (t.validators ?? []).find((r) => isCloseRule(r, key.split('/')[1]));
    if (!rule) missing.push(t.name);
    else if (rule.parameters.key !== key || String(rule.parameters.disabled) === 'true'
      || JSON.stringify(parseConfig(rule.parameters.config)) !== JSON.stringify(config)) stale.push(t.name);
  }
  return { ok: !missing.length && !stale.length && doneTransitions(workflow, statuses).length > 0, missing, stale };
}

/**
 * POST /rest/api/3/workflows/update body: the workflow as Jira returned it (bulk get), with the close
 * rule set on each transition into Done (added, or its key/config refreshed). Nothing else changes.
 */
export function closeRuleUpdateBody(workflow, statuses, { key, config, ruleId }) {
  const done = new Set(doneTransitions(workflow, statuses).map((t) => t.id));
  const rule = (existing) => ({
    ruleKey: EXPRESSION_VALIDATOR,
    parameters: { key, config: JSON.stringify(config), id: existing?.parameters?.id ?? ruleId, disabled: 'false', tag: '' },
  });
  const used = new Set((workflow.statuses ?? []).map((s) => s.statusReference));
  return {
    statuses: (statuses ?? []).filter((s) => used.has(s.statusReference ?? s.id)).map((s) => ({
      id: String(s.id), name: s.name, statusCategory: s.statusCategory, statusReference: s.statusReference ?? String(s.id), description: s.description ?? '',
    })),
    workflows: [{
      id: workflow.id,
      description: workflow.description ?? '',
      version: workflow.version,
      ...(workflow.startPointLayout ? { startPointLayout: workflow.startPointLayout } : {}),
      statuses: (workflow.statuses ?? []).map((s) => ({ statusReference: s.statusReference, properties: s.properties ?? {}, ...(s.layout ? { layout: s.layout } : {}) })),
      transitions: (workflow.transitions ?? []).map((t) => {
        if (!done.has(t.id)) return t;
        const mine = (t.validators ?? []).find((r) => isCloseRule(r));
        const others = (t.validators ?? []).filter((r) => !isCloseRule(r));
        return { ...t, validators: [...others, rule(mine)] };
      }),
    }],
  };
}
