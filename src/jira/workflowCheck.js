// Can a CAPA (and a Training task) move To Do -> In Progress -> Done in its Jira workflow?
// Pure: reads the response of POST /rest/api/3/workflows ("Bulk get workflows"), which lists the
// workflows with their transitions and the statuses with their category (TODO | IN_PROGRESS | DONE).
//
// A transition can be taken from a status when it is GLOBAL (from any status) or one of its links
// starts at that status. Conditions (who may take it) are not in this response, so a transition the
// check finds can still be hidden from a user; ClosedLoop then names what Jira offered instead.

const CATEGORY = { TODO: 'To Do', IN_PROGRESS: 'In Progress', DONE: 'Done' };

/** Statuses of one category in a workflow, as status references. */
function inCategory(workflow, categories, category) {
  return (workflow.statuses ?? []).map((s) => s.statusReference).filter((ref) => categories.get(ref) === category);
}

/** Transitions from any of `from` into a status of category `to`. */
function moves(workflow, categories, from, to) {
  const start = new Set(from);
  return (workflow.transitions ?? []).filter((t) => {
    if (categories.get(t.toStatusReference) !== to) return false;
    if (t.type === 'GLOBAL') return true;
    return (t.links ?? []).some((l) => start.has(l.fromStatusReference));
  });
}

/** True when the transition's post functions empty the resolution field. */
function clearsResolution(t) {
  return (t.actions ?? []).some((a) => a.ruleKey === 'system:update-field'
    && a.parameters?.field === 'resolution' && !a.parameters?.value);
}

/**
 * One workflow: { name, ok, missing: ['To Do → In Progress', …] }. The path needed is
 * To Do -> In Progress (approval) and In Progress -> Done (a CAPA proved FIXED, a task completed).
 */
export function checkWorkflow(workflow, statuses) {
  const categories = new Map((statuses ?? []).map((s) => [s.statusReference ?? s.id, s.statusCategory]));
  const todo = inCategory(workflow, categories, 'TODO');
  const doing = inCategory(workflow, categories, 'IN_PROGRESS');
  const missing = [];
  if (!doing.length) missing.push(`an ${CATEGORY.IN_PROGRESS} status`);
  else if (!moves(workflow, categories, todo, 'IN_PROGRESS').length) missing.push(`${CATEGORY.TODO} → ${CATEGORY.IN_PROGRESS}`);
  if (doing.length && !moves(workflow, categories, doing, 'DONE').length) missing.push(`${CATEGORY.IN_PROGRESS} → ${CATEGORY.DONE}`);
  // A day-60 reopen moves a CAPA out of Done: the move must clear the resolution, or JQL
  // "resolution = Unresolved" misses the reopened CAPA.
  const done = inCategory(workflow, categories, 'DONE');
  const reopens = moves(workflow, categories, done, 'IN_PROGRESS');
  if (reopens.length && !reopens.every(clearsResolution)) missing.push(`${CATEGORY.DONE} → ${CATEGORY.IN_PROGRESS} that clears the resolution`);
  return { name: workflow.name ?? 'the workflow', ok: missing.length === 0, missing };
}

/** All workflows in the response; ok only if each of them has the path. */
export function checkWorkflows(response) {
  const results = (response?.workflows ?? []).map((w) => checkWorkflow(w, response.statuses));
  return { ok: results.length > 0 && results.every((r) => r.ok), results };
}

/** Why a move found no transition, from GET /issue/{key}/transitions: names what Jira offered. */
export function noTransitionReason(statusName, category, transitions) {
  const want = { indeterminate: CATEGORY.IN_PROGRESS, done: CATEGORY.DONE, new: CATEGORY.TODO }[category] ?? category;
  const offered = (transitions ?? []).map((t) => `${t.name}${t.to?.name && t.to.name !== t.name ? ` (to ${t.to.name})` : ''}`);
  return `the workflow has no move from "${statusName ?? 'its status'}" to an ${want} status that you can take`
    + (offered.length ? ` (Jira offers: ${offered.join(', ')})` : ' (Jira offers no moves from there)');
}
