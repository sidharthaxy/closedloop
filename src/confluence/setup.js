// Confluence REST calls Setup needs, made as the user (api.asUser). ClosedLoop is a Jira app that is
// also installed in Confluence (app.compatibility in manifest.yml); requestConfluence fails if not.
// Scopes (checked with the Forge MCP get-api-required-scopes):
//   read:space:confluence   GET /wiki/api/v2/spaces, GET /wiki/api/v2/spaces/{id}
//   write:confluence-space  POST /wiki/rest/api/space (v1: works for users with "Create spaces")
//   read:page:confluence    GET /wiki/api/v2/pages, GET /wiki/api/v2/pages/{id}
//   write:page:confluence   POST /wiki/api/v2/pages

import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';

async function call(path, { method = 'GET', body, what, allow404 = false } = {}) {
  let res;
  try {
    res = await api.asUser().requestConfluence(path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    // Thrown, not an HTTP status: typically Confluence is missing or ClosedLoop is not installed in it.
    throw new ApiError('Confluence', 0, `not installed or not reachable (${e?.message ?? e})`, what);
  }
  if (allow404 && res.status === 404) return null;
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {
    json = text;
  }
  if (!res.ok) throw new ApiError('Confluence', res.status, json, what);
  return json;
}

const toSpace = (s) => s && {
  id: String(s.id),
  key: s.key,
  name: s.name,
  homepageId: s.homepageId ? String(s.homepageId) : null,
  description: s.description?.plain?.value ?? '',
  status: s.status,
};

export const confluenceSetupClient = {
  async getSpace(id) {
    return toSpace(await call(route`/wiki/api/v2/spaces/${String(id)}?description-format=plain`, { allow404: true, what: 'read space' }));
  },

  async getSpaceByKey(key) {
    const r = await call(route`/wiki/api/v2/spaces?keys=${key}&description-format=plain`, { what: 'find space' });
    const s = (r?.results ?? []).find((x) => x.key?.toUpperCase() === key.toUpperCase());
    return s ? toSpace(s) : null;
  },

  async createSpace({ key, name, description }) {
    return call(route`/wiki/rest/api/space`, {
      method: 'POST',
      what: 'create space',
      body: { key, name, description: { plain: { value: description, representation: 'plain' } } },
    });
  },

  async getPage(id) {
    return call(route`/wiki/api/v2/pages/${String(id)}`, { allow404: true, what: 'read page' });
  },

  async findPage(spaceId, title) {
    const r = await call(route`/wiki/api/v2/pages?space-id=${String(spaceId)}&title=${title}&status=current`, { what: 'find page' });
    return (r?.results ?? []).find((p) => p.title === title) ?? null;
  },

  async createPage({ spaceId, parentId, title, storage }) {
    return call(route`/wiki/api/v2/pages`, {
      method: 'POST',
      what: 'create page',
      body: {
        spaceId: String(spaceId),
        ...(parentId ? { parentId: String(parentId) } : {}),
        status: 'current',
        title,
        body: { representation: 'storage', value: storage },
      },
    });
  },
};
