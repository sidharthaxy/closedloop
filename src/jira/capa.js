// Jira calls for CAPA issues made by detection. Detection runs in a queue job with no user present,
// so these calls are made as the app (CLAUDE.md: asApp only in triggers and queue jobs).
// Scopes (checked with the Forge MCP get-api-required-scopes):
//   write:jira-work  POST /rest/api/3/issue (with `properties`), POST /rest/api/3/issue/{key}/comment
//   read:jira-work   GET /rest/api/3/issue/{key}, GET /rest/api/3/search/jql,
//                    GET /rest/api/3/issue/{key}/transitions, GET /rest/api/3/issue/{key}/properties/{p}
//   write:jira-work  POST /rest/api/3/issue/{key}/transitions, PUT /rest/api/3/issue/{key}/properties/{p}
//   write:jira-work  DELETE /rest/api/3/issue/{key} (Remove demo data: only issues ClosedLoop created for the demo)

import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';
import { PROPERTY_KEY } from './capaText.js';

async function call(path, { method = 'GET', body, what, allow404 = false } = {}) {
  const res = await api.asApp().requestJira(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (allow404 && res.status === 404) return null;
  const textBody = await res.text();
  let json = null;
  try {
    json = textBody ? JSON.parse(textBody) : null;
  } catch (e) {
    json = textBody;
  }
  if (!res.ok) throw new ApiError('Jira', res.status, json, what);
  return json ?? {};
}

export const capaJiraClient = {
  /**
   * Deletes an issue ClosedLoop created for the demo factory. Returns 'deleted' or 'missing'; throws
   * (ApiError with the status) if Jira refuses, for example without the Delete issues permission.
   */
  async deleteIssue(issueKey) {
    const r = await call(route`/rest/api/3/issue/${issueKey}?deleteSubtasks=${'true'}`, { method: 'DELETE', what: 'delete demo issue', allow404: true });
    return r === null ? 'missing' : 'deleted';
  },

  /** Dev only (Remove test leftovers): every issue in ClosedLoop's own project, oldest first. */
  async issuesInProject(projectKey) {
    const out = [];
    let nextPageToken = null;
    do {
      const r = await call(route`/rest/api/3/search/jql`, {
        method: 'POST',
        what: 'list issues in the CAPA project',
        body: { jql: `project = ${projectKey} ORDER BY key ASC`, fields: ['summary', 'issuetype', 'status'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) },
      });
      for (const i of r.issues ?? []) out.push({ key: i.key, summary: i.fields?.summary ?? '', type: i.fields?.issuetype?.name ?? '', status: i.fields?.status?.name ?? '' });
      nextPageToken = r.nextPageToken ?? null;
    } while (nextPageToken && out.length < 1000);
    return out;
  },

  /** Keys of the CAPAs (issue type CAPA) in Jira's Done category. JQL from validated parts only. */
  async doneCapaKeys(projectKey, issueTypeId) {
    if (!/^[A-Z][A-Z0-9_]{0,9}$/.test(String(projectKey)) || !/^\d+$/.test(String(issueTypeId))) return [];
    const out = [];
    let nextPageToken = null;
    do {
      const r = await call(route`/rest/api/3/search/jql`, {
        method: 'POST',
        what: 'list closed CAPAs',
        body: { jql: `project = ${projectKey} AND issuetype = ${issueTypeId} AND statusCategory = Done ORDER BY key ASC`, fields: ['status'], maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) },
      });
      for (const i of r.issues ?? []) out.push({ key: i.key });
      nextPageToken = r.nextPageToken ?? null;
    } while (nextPageToken && out.length < 2000);
    return out;
  },

  /** Creates a CAPA issue with its `closedloop` property in the same request. Returns { id, key }. */
  async createIssue({ projectKey, issueTypeId, summary, description, property }) {
    const r = await call(route`/rest/api/3/issue`, {
      method: 'POST',
      what: 'create CAPA issue',
      body: {
        fields: { project: { key: projectKey }, issuetype: { id: String(issueTypeId) }, summary, description },
        properties: [{ key: PROPERTY_KEY, value: property }],
      },
    });
    return { id: String(r.id), key: r.key };
  },

  /** Adds a comment. Returns false if the issue no longer exists. */
  async addComment(issueKey, body) {
    const r = await call(route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', what: 'comment on CAPA', body: { body }, allow404: true });
    return r !== null;
  },

  /**
   * Moves the issue to a status in the given category ('done', 'indeterminate' = in progress, 'new'),
   * unless it is already there. Returns 'moved' | 'already' | 'missing' | 'no-transition'.
   */
  async transitionToCategory(issueKey, category, fallback = null) {
    const issue = await call(route`/rest/api/3/issue/${issueKey}?fields=${'status'}`, { what: 'read CAPA status', allow404: true });
    if (!issue) return 'missing';
    if (issue.fields?.status?.statusCategory?.key === category) return 'already';
    const r = await call(route`/rest/api/3/issue/${issueKey}/transitions`, { what: 'read CAPA transitions' });
    const list = r.transitions ?? [];
    const pick = list.find((t) => t.to?.statusCategory?.key === category)
      ?? (fallback ? list.find((t) => t.to?.statusCategory?.key === fallback) : null);
    if (!pick) return 'no-transition';
    await call(route`/rest/api/3/issue/${issueKey}/transitions`, { method: 'POST', what: 'move CAPA', body: { transition: { id: pick.id } } });
    return 'moved';
  },

  /** Merges fields into the `closedloop` property, keeping fields others wrote (root cause etc.). */
  async mergeProperty(issueKey, fields) {
    const cur = await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { what: 'read closedloop property', allow404: true });
    const value = { ...(cur?.value ?? {}), ...fields };
    await call(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, { method: 'PUT', what: 'write closedloop property', body: value });
    return value;
  },

  async issueExists(issueKey) {
    return (await call(route`/rest/api/3/issue/${issueKey}?fields=${'summary'}`, { what: 'read CAPA issue', allow404: true })) !== null;
  },

  /**
   * Finds the issue a detection run created for this signal, if it got that far before stopping:
   * recent issues in the project whose `closedloop` property names the signal.
   */
  async findIssueForSignal(projectKey, signalId) {
    const jql = `project = "${projectKey}" AND created >= -14d ORDER BY created DESC`;
    const r = await call(route`/rest/api/3/search/jql?jql=${jql}&maxResults=${100}&fields=${'summary'}&properties=${PROPERTY_KEY}`, { what: 'search CAPA issues' });
    const hit = (r.issues ?? []).find((i) => i.properties?.[PROPERTY_KEY]?.detection?.signalId === signalId);
    return hit ? { id: String(hit.id), key: hit.key } : null;
  },
};
