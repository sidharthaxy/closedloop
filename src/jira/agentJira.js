// Jira calls made by the agent's actions, as the user who is chatting (api.asUser, CLAUDE.md).
// Scopes (checked with get-api-required-scopes): write:jira-work for POST /rest/api/3/issue and
// POST /rest/api/3/issue/{key}/comment. Never transitions an issue: actions do not close CAPAs.

import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';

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

export const agentJira = {
  /** Adds a comment as the user. Returns false if the issue does not exist. */
  async addComment(issueKey, body) {
    return (await call(route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', what: 'comment on CAPA', body: { body }, allow404: true })) !== null;
  },

  /** Creates an issue as the user. Returns { id, key }. */
  async createIssue({ projectKey, issueTypeId, summary, description }) {
    const r = await call(route`/rest/api/3/issue`, {
      method: 'POST',
      what: 'create training task',
      body: { fields: { project: { key: projectKey }, issuetype: { id: String(issueTypeId) }, summary, description } },
    });
    return { id: String(r.id), key: r.key };
  },
};
