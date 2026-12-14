// Confluence calls for SOP pages and shift briefs, made as the user (api.asUser): the agent's actions
// and the Demo tab run with a user present (CLAUDE.md). Scopes (checked with get-api-required-scopes):
//   read:page:confluence     GET /wiki/api/v2/spaces/{id}/pages, GET /wiki/api/v2/pages/{id}
//   write:page:confluence    POST /wiki/api/v2/pages (status current, or draft for a shift brief)
//   delete:page:confluence   DELETE /wiki/api/v2/pages/{id} (only the dev fixture's own SOP page)
// Nothing here publishes a new version of an existing SOP: that is the Approve button (M6).

import api, { route } from '@forge/api';
import { ApiError } from '../lib/apiError.js';
import { getSetting } from '../db/queries.js';

async function call(path, { method = 'GET', body, what, allow404 = false } = {}) {
  let res;
  try {
    res = await api.asUser().requestConfluence(path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    throw new ApiError('Confluence', 0, `not installed or not reachable (${e?.message ?? e})`, what);
  }
  if (allow404 && res.status === 404) return null;
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = text; }
  if (!res.ok) throw new ApiError('Confluence', res.status, json, what);
  return json ?? {};
}

/** The QMS space and its pages, as Setup recorded them: { spaceId, spaceKey, sopsPageId, briefsPageId } or null. */
export async function qmsSpace(get = getSetting) {
  let state = null;
  try { state = JSON.parse((await get('setup.state')) ?? 'null'); } catch (e) { state = null; }
  if (!state?.space?.id) return null;
  return {
    spaceId: String(state.space.id), spaceKey: state.space.key,
    sopsPageId: state.pages?.pageSops ?? null, briefsPageId: state.pages?.pageShiftBriefs ?? null,
  };
}

export const sopClient = {
  /** The current page in the space whose title starts with the SOP code ("SOP-L2-S35 ..."), or null. */
  async findSopPage(spaceId, sopCode) {
    const want = sopCode.toUpperCase();
    let cursor = null;
    for (let i = 0; i < 4; i += 1) {
      const path = cursor
        ? route`/wiki/api/v2/spaces/${String(spaceId)}/pages?limit=${250}&status=${'current'}&cursor=${cursor}`
        : route`/wiki/api/v2/spaces/${String(spaceId)}/pages?limit=${250}&status=${'current'}`;
      const r = await call(path, { what: 'list QMS pages' });
      const hit = (r.results ?? []).find((p) => {
        const t = String(p.title ?? '').toUpperCase();
        return t === want || t.startsWith(`${want} `);
      });
      if (hit) return { id: String(hit.id), title: hit.title };
      const next = r._links?.next ?? '';
      cursor = /[?&]cursor=([^&]+)/.exec(next)?.[1] ? decodeURIComponent(/[?&]cursor=([^&]+)/.exec(next)[1]) : null;
      if (!cursor) break;
    }
    return null;
  },

  /** { id, title, spaceId, version, storage } or null. */
  async readPage(id) {
    const p = await call(route`/wiki/api/v2/pages/${String(id)}?body-format=${'storage'}`, { what: 'read SOP page', allow404: true });
    if (!p) return null;
    return { id: String(p.id), title: p.title, spaceId: String(p.spaceId), version: p.version?.number ?? null, storage: p.body?.storage?.value ?? '', status: p.status };
  },

  async createPage({ spaceId, parentId, title, storage, draft = false }) {
    const p = await call(route`/wiki/api/v2/pages`, {
      method: 'POST',
      what: draft ? 'create draft page' : 'create page',
      body: {
        spaceId: String(spaceId), status: draft ? 'draft' : 'current', title,
        ...(parentId ? { parentId: String(parentId) } : {}),
        body: { representation: 'storage', value: storage },
      },
    });
    return { id: String(p.id), title: p.title, webui: p._links?.webui ?? null, base: p._links?.base ?? null };
  },

  async deletePage(id) {
    const r = await call(route`/wiki/api/v2/pages/${String(id)}`, { method: 'DELETE', what: 'delete page', allow404: true });
    return r !== null;
  },
};
