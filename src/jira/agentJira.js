// Jira calls made as the user who is present (api.asUser, CLAUDE.md): the agent's actions and the
// CAPA panel's buttons (M6). Scopes (checked with get-api-required-scopes):
//   write:jira-work  POST /rest/api/3/issue, POST /rest/api/3/issue/{key}/comment, POST /rest/api/3/issueLink,
//                    POST /rest/api/3/issue/{key}/transitions, PUT /rest/api/3/issue/{key}/properties/{p}
//   read:jira-work   GET /rest/api/3/issue/{key}, GET .../transitions, GET .../properties/{p}
//   read:jira-user   GET /rest/api/3/myself (the approver's display name for the SOP version message),
//                    GET /rest/api/3/user/assignable/search (picking shift supervisors on Setup)
// The agent's actions use addComment and createIssue only; they never transition an issue.

import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';
import { PROPERTY_KEY } from './capaText.js';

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

  /** { accountId, displayName } of the user who clicked. */
  async myself() {
    return user(await call(route`/rest/api/3/myself`, { what: 'read your Jira profile' }));
  },

  /** Users who can be assigned issues in the project, matching the query. */
  async assignableUsers(projectKey, query) {
    const r = await call(route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${query}&maxResults=${10}`, { what: 'search users' });
    return (Array.isArray(r) ? r : []).filter((u) => u.accountType === 'atlassian' || !u.accountType).map(user);
  },

  /** Moves the issue to a status in the category ('new' | 'indeterminate' | 'done') unless it is there. */
  async transitionToCategory(issueKey, category) {
    const issue = await call(route`/rest/api/3/issue/${issueKey}?fields=${'status'}`, { what: 'read issue status', allow404: true });
    if (!issue) return 'missing';
    if (issue.fields?.status?.statusCategory?.key === category) return 'already';
    const r = await call(route`/rest/api/3/issue/${issueKey}/transitions`, { what: 'read issue transitions' });
    const pick = (r.transitions ?? []).find((t) => t.to?.statusCategory?.key === category);
    if (!pick) return 'no-transition';
    await call(route`/rest/api/3/issue/${issueKey}/transitions`, { method: 'POST', what: 'move issue', body: { transition: { id: pick.id } } });
    return 'moved';
  },

  /** Merges fields into the CAPA's `closedloop` property. */
  async mergeProperty(issueKey, fields) {
    const cur = await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { what: 'read closedloop property', allow404: true });
    const value = { ...(cur?.value ?? {}), ...fields };
    await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { method: 'PUT', what: 'write closedloop property', body: value });
    return value;
  },
};
