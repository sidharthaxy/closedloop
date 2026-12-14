// Jira REST calls Setup needs, made as the user (api.asUser) so Jira applies their own permissions.
// Scopes (checked with the Forge MCP get-api-required-scopes):
//   read:jira-work            GET project/{idOrKey}, GET projectvalidate/key, GET project/search,
//                             GET mypermissions, GET issuetype, GET issuetype/{id}
//   manage:jira-configuration POST project, POST issuetype, GET/POST issuetypescheme,
//                             GET issuetypescheme/mapping, GET/PUT issuetypescheme/project,
//                             PUT issuetypescheme/{id}/issuetype,
//                             POST workflows (bulk get: the project's workflows, read only)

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
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {
    json = text;
  }
  if (!res.ok) throw new ApiError('Jira', res.status, json, what);
  return json;
}

export const jiraSetupClient = {
  async getProject(idOrKey) {
    return call(route`/rest/api/3/project/${String(idOrKey)}`, { allow404: true, what: 'read project' });
  },

  /** True when no project uses the key and Jira accepts it as a key. */
  async isKeyFree(key) {
    const r = await call(route`/rest/api/3/projectvalidate/key?key=${key}`, { what: 'check project key' });
    return !(r?.errors && Object.keys(r.errors).length) && !(r?.errorMessages?.length);
  },

  async isProjectNameTaken(name) {
    const r = await call(route`/rest/api/3/project/search?query=${name}&maxResults=${50}`, { what: 'search projects' });
    return (r?.values ?? []).some((p) => p.name.toLowerCase() === name.toLowerCase());
  },

  /** The workflows (with statuses and transitions) the project's issue types use. Read only. */
  async readWorkflows(projectId, issueTypeIds) {
    return call(route`/rest/api/3/workflows`, {
      method: 'POST',
      what: 'read the CAPA project workflow',
      body: { projectAndIssueTypes: issueTypeIds.map((issueTypeId) => ({ projectId: String(projectId), issueTypeId: String(issueTypeId) })) },
    });
  },

  async isAdmin() {
    const r = await call(route`/rest/api/3/mypermissions?permissions=${'ADMINISTER'}`, { what: 'read permissions' });
    return Boolean(r?.permissions?.ADMINISTER?.havePermission);
  },

  async createProject({ key, name, description, leadAccountId }) {
    return call(route`/rest/api/3/project`, {
      method: 'POST',
      what: 'create project',
      body: {
        key,
        name,
        description,
        leadAccountId,
        projectTypeKey: 'business',
        projectTemplateKey: 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking',
        assigneeType: 'UNASSIGNED',
      },
    });
  },

  async getIssueType(id) {
    return call(route`/rest/api/3/issuetype/${String(id)}`, { allow404: true, what: 'read issue type' });
  },

  async listIssueTypes() {
    return (await call(route`/rest/api/3/issuetype`, { what: 'list issue types' })) ?? [];
  },

  async createIssueType({ name, description }) {
    return call(route`/rest/api/3/issuetype`, {
      method: 'POST',
      what: 'create issue type',
      body: { name, description, hierarchyLevel: 0 },
    });
  },

  async getIssueTypeScheme(id) {
    const r = await call(route`/rest/api/3/issuetypescheme?id=${String(id)}`, { what: 'read issue type scheme' });
    return r?.values?.[0] ?? null;
  },

  /** The scheme a company-managed project uses (id, name, description), or null. */
  async getProjectIssueTypeScheme(projectId) {
    const r = await call(route`/rest/api/3/issuetypescheme/project?projectId=${String(projectId)}`, { what: 'read project issue type scheme' });
    const s = r?.values?.[0]?.issueTypeScheme;
    return s ? { id: String(s.id), name: s.name, description: s.description ?? '' } : null;
  },

  async getIssueTypeSchemeItems(schemeId) {
    const ids = [];
    let startAt = 0;
    for (;;) {
      const r = await call(route`/rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=${String(schemeId)}&startAt=${startAt}&maxResults=${50}`, { what: 'read issue type scheme' });
      const values = r?.values ?? [];
      ids.push(...values.map((v) => String(v.issueTypeId)));
      if (r?.isLast !== false || !values.length) return ids;
      startAt += values.length;
    }
  },

  async createIssueTypeScheme({ name, description, issueTypeIds, defaultIssueTypeId }) {
    return call(route`/rest/api/3/issuetypescheme`, {
      method: 'POST',
      what: 'create issue type scheme',
      body: { name, description, issueTypeIds, defaultIssueTypeId },
    });
  },

  async addIssueTypesToScheme(schemeId, issueTypeIds) {
    await call(route`/rest/api/3/issuetypescheme/${String(schemeId)}/issuetype`, {
      method: 'PUT',
      what: 'add issue types to scheme',
      body: { issueTypeIds },
    });
  },

  async assignIssueTypeScheme(schemeId, projectId) {
    await call(route`/rest/api/3/issuetypescheme/project`, {
      method: 'PUT',
      what: 'assign issue type scheme',
      body: { issueTypeSchemeId: String(schemeId), projectId: String(projectId) },
    });
  },
};
