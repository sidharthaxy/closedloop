// Jira REST calls Setup needs, made as the user (api.asUser) so Jira applies their own permissions.
// Scopes (checked with the Forge MCP get-api-required-scopes):
//   read:jira-work            GET project/{idOrKey}, GET projectvalidate/key, GET project/search,
//                             GET mypermissions, GET issuetype, GET issuetype/{id}
//   manage:jira-configuration POST project, POST issuetype, GET/POST issuetypescheme,
//                             GET issuetypescheme/mapping, GET/PUT issuetypescheme/project,
//                             PUT issuetypescheme/{id}/issuetype,
//                             POST workflows (bulk get: the project's workflows, read only),
//                             POST workflows/create, GET statuses/search, POST workflowscheme,
//                             GET workflowscheme/{id}, GET/PUT workflowscheme/project
//   read:jira-work            GET resolution/search
//   manage:jira-configuration POST workflows/update (M9: the close rule on ClosedLoop's own workflow)
//   (as the app)              GET myself: the app's own account id, which the close rule lets through
// All need the Administer Jira global permission (a site or Jira admin; never an org admin).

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

  /** Workflows by name (bulk get), to find ClosedLoop's own workflow again. Read only. */
  async readWorkflowsByName(names) {
    try {
      return await call(route`/rest/api/3/workflows`, {
        method: 'POST',
        what: 'read workflows',
        body: { workflowNames: names },
      });
    } catch (e) {
      // An unknown name can come back as 400/404 rather than an empty list: not found either way.
      if (e instanceof ApiError && [400, 404].includes(e.status)) return { workflows: [] };
      throw e;
    }
  },

  /** The site's global statuses (all pages), to reuse To Do / In Progress / Done. */
  async listStatuses() {
    const out = [];
    let startAt = 0;
    for (let page = 0; page < 20; page += 1) {
      const r = await call(route`/rest/api/3/statuses/search?startAt=${startAt}&maxResults=${200}`, { what: 'list statuses' });
      const values = r?.values ?? [];
      out.push(...values);
      if (r?.isLast !== false || !values.length) break;
      startAt += values.length;
    }
    return out;
  },

  async listResolutions() {
    const r = await call(route`/rest/api/3/resolution/search?maxResults=${100}`, { what: 'list resolutions' });
    return r?.values ?? [];
  },

  async createWorkflow(body) {
    return call(route`/rest/api/3/workflows/create`, { method: 'POST', what: 'create workflow', body });
  },

  /** POST /rest/api/3/workflows/update with one workflow (only ever ClosedLoop's own). */
  async updateWorkflow(body) {
    return call(route`/rest/api/3/workflows/update`, { method: 'POST', what: 'update the ClosedLoop workflow', body });
  },

  /** The app's own Jira account (the user Jira sees when ClosedLoop moves a CAPA as the app). */
  async appAccountId() {
    const res = await api.asApp().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new ApiError('Jira', res.status, await res.text(), 'read the app account');
    return (await res.json()).accountId;
  },

  async getWorkflowScheme(id) {
    return call(route`/rest/api/3/workflowscheme/${String(id)}`, { allow404: true, what: 'read workflow scheme' });
  },

  async createWorkflowScheme({ name, description, workflowName, issueTypeIds }) {
    return call(route`/rest/api/3/workflowscheme`, {
      method: 'POST',
      what: 'create workflow scheme',
      body: {
        name,
        description,
        defaultWorkflow: workflowName,
        issueTypeMappings: Object.fromEntries(issueTypeIds.map((id) => [String(id), workflowName])),
      },
    });
  },

  /** The workflow scheme the project uses: { id, name, description } or null. */
  async getProjectWorkflowScheme(projectId) {
    const r = await call(route`/rest/api/3/workflowscheme/project?projectId=${String(projectId)}`, { what: 'read project workflow scheme' });
    const s = r?.values?.[0]?.workflowScheme;
    return s ? { id: String(s.id), name: s.name, description: s.description ?? '' } : null;
  },

  /** Jira does this only while the project has no work items (a fresh install). */
  async assignWorkflowScheme(schemeId, projectId) {
    await call(route`/rest/api/3/workflowscheme/project`, {
      method: 'PUT',
      what: 'assign workflow scheme',
      body: { projectId: String(projectId), workflowSchemeId: String(schemeId) },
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
