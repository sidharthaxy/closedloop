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
