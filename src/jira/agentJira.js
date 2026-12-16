// Jira calls made as the user who is present (api.asUser, CLAUDE.md): the agent's actions and the
// CAPA panel's buttons (M6). Scopes (checked with get-api-required-scopes):
//   write:jira-work  POST /rest/api/3/issue, POST /rest/api/3/issue/{key}/comment, POST /rest/api/3/issueLink,
//                    POST /rest/api/3/issue/{key}/transitions, PUT /rest/api/3/issue/{key}/properties/{p},
//                    PUT /rest/api/3/issue/{key}/assignee (a training task, when its shift supervisor is set)
//   read:jira-work   GET /rest/api/3/issue/{key} (also ?fields=status for the agent's CAPA status), GET .../transitions, GET .../properties/{p},
//                    GET /rest/api/3/mypermissions (M9: may the user close a CAPA without proof)
//   read:jira-user   GET /rest/api/3/myself (the approver's display name for the SOP version message),
//                    GET /rest/api/3/user/assignable/search (picking shift supervisors on Setup)
// The agent's actions use issueStatuses, addComment, createIssue and linkIssues only; they never transition or assign
// an issue (create-training-tasks runs the follow-up without moveStatus).

import { userError } from '../lib/plainError.js';
import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';
import { PROPERTY_KEY } from './capaText.js';
import { noTransitionReason } from './workflowCheck.js';

async function call(path, { method = 'GET', body, what, allow404 = false } = {}) {
  const res = await api.asUser().requestJira(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (allow404 && res.status === 404) return null;
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = text; }
  if (!res.ok) throw new ApiError('Jira', res.status, json, what);
  return json ?? {};
}

const user = (u) => ({ accountId: u.accountId, displayName: u.displayName ?? null });

export const agentJira = {
  /** Adds a comment as the user. Returns false if the issue does not exist. */
  async addComment(issueKey, body) {
    return (await call(route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', what: 'comment on CAPA', body: { body }, allow404: true })) !== null;
  },

  /** Creates an issue as the user. Returns { id, key }. */
  async createIssue({ projectKey, issueTypeId, summary, description, assigneeId = null }) {
    const r = await call(route`/rest/api/3/issue`, {
      method: 'POST',
      what: 'create training task',
      body: {
        fields: {
          project: { key: projectKey }, issuetype: { id: String(issueTypeId) }, summary, description,
          ...(assigneeId ? { assignee: { accountId: assigneeId } } : {}),
        },
      },
    });
    return { id: String(r.id), key: r.key };
  },

  /** "Relates" link between two issues. */
  async linkIssues(fromKey, toKey, type = 'Relates') {
    await call(route`/rest/api/3/issueLink`, {
      method: 'POST', what: 'link training task to CAPA',
      body: { type: { name: type }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } },
    });
    return true;
  },

  /**
   * Jira status of each CAPA as the user sees it: { [key]: { name, category } }. A key that cannot be
   * read (deleted, no permission, a Jira error) is left out, and the caller falls back to ClosedLoop's stage.
   */
  async issueStatuses(keys) {
    const out = {};
    await Promise.all([...new Set(keys)].slice(0, 40).map(async (key) => {
      try {
        const r = await call(route`/rest/api/3/issue/${key}?fields=status`, { what: 'read CAPA status', allow404: true });
        const s = r?.fields?.status;
        if (s) out[key] = { name: s.name, category: s.statusCategory?.key ?? null };
      } catch (e) {
        // Unknown: the action says the status comes from ClosedLoop.
      }
    }));
    return out;
  },

  /** { accountId, displayName } of the user who clicked. */
  async myself() {
    return user(await call(route`/rest/api/3/myself`, { what: 'read your Jira profile' }));
  },

  /** Users who can be assigned issues in the project, matching the query. */
  async assignableUsers(projectKey, query) {
    const r = await call(route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${query}&maxResults=${10}`, { what: 'search users' });
    return (Array.isArray(r) ? r : []).filter((u) => u.accountType === 'atlassian' || !u.accountType).map(user);
  },

  /**
   * Moves the issue to a status in the category ('new' | 'indeterminate' | 'done') unless it is there.
   * Returns 'moved' | 'already' | 'missing' | 'moved-on' (with onlyFrom,
   * when the issue is in another category than onlyFrom). No transition the user can take is an error that names
   * the issue's status and what Jira offered, so the panel can say why.
   */
  async transitionToCategory(issueKey, category, { onlyFrom = null } = {}) {
    const issue = await call(route`/rest/api/3/issue/${issueKey}?fields=${'status'}`, { what: 'read issue status', allow404: true });
    if (!issue) return 'missing';
    const now = issue.fields?.status?.statusCategory?.key;
    if (now === category) return 'already';
    if (onlyFrom && now !== onlyFrom) return 'moved-on'; // e.g. a CAPA closed since: never pull it back
    const r = await call(route`/rest/api/3/issue/${issueKey}/transitions`, { what: 'read issue transitions' });
    const pick = (r.transitions ?? []).find((t) => t.to?.statusCategory?.key === category);
    if (!pick) throw userError(noTransitionReason(issue.fields?.status?.name, category, r.transitions));
    await call(route`/rest/api/3/issue/${issueKey}/transitions`, { method: 'POST', what: 'move issue', body: { transition: { id: pick.id } } });
    return 'moved';
  },

  /** Assigns the issue (a training task) to the account. */
  async assignIssue(issueKey, accountId) {
    await call(route`/rest/api/3/issue/${issueKey}/assignee`, { method: 'PUT', what: 'assign the training task', body: { accountId } });
    return true;
  },

  /** May the user administer the project (a "manager" who may close a CAPA without proof)? */
  async isProjectAdmin(projectKey) {
    // A Jira administrator (global ADMINISTER) administers every project in Jira Cloud, whatever the
    // project's permission scheme grants, so either permission counts.
    const r = await call(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${'ADMINISTER_PROJECTS,ADMINISTER'}`, { what: 'read your project permissions' });
    return Boolean(r?.permissions?.ADMINISTER_PROJECTS?.havePermission || r?.permissions?.ADMINISTER?.havePermission);
  },

  /** Merges fields into the CAPA's `closedloop` property. */
  async mergeProperty(issueKey, fields) {
    const cur = await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { what: 'read closedloop property', allow404: true });
    const value = { ...(cur?.value ?? {}), ...fields };
    await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { method: 'PUT', what: 'write closedloop property', body: value });
    return value;
  },
};
