import { describe, expect, it } from 'vitest';
import { ApiError, runStep } from '../src/setup/steps.js';
import { MARK, STEP_IDS, candidateKey, candidateTypeName, sopTemplateStorage } from '../src/setup/content.js';

// An in-memory Atlassian site with Atlassian's seeded demo data: a CAPA project, a QMS space and a
// "CAPA" issue type that ClosedLoop did not create. Every write is logged so tests can prove what
// was (and was not) changed.
function fakeSite({ admin = true, canCreateSpace = true, hiddenSpaceKeys = [] } = {}) {
  let nextId = 20000;
  const id = () => String(nextId++);
  const writes = [];
  const site = {
    projects: [{ id: '10000', key: 'CAPA', name: 'CAPA tracker', description: 'Seeded by Atlassian' }],
    issueTypes: [
      { id: '1', name: 'Task', description: '' },
      { id: '2', name: 'CAPA', description: 'Seeded type' },
      { id: '3', name: 'Epic', description: '' },
    ],
    schemes: [{ id: '100', name: 'Default', description: '', items: ['1', '2', '3'] }],
    projectScheme: { 10000: '100' },
    spaces: [{ id: '500', key: 'QMS', name: 'Quality', homepageId: '501', description: 'Seeded space' }, ...hiddenSpaceKeys.map((k, i) => ({ id: `90${i}`, key: k, name: 'hidden', homepageId: null, description: '', hidden: true }))],
    pages: [{ id: '501', spaceId: '500', title: 'Quality home', status: 'current', parentId: null }],
    writes,
  };
  const deny = () => {
    throw new ApiError('Jira', 403, { errorMessages: ['You do not have permission'] }, 'write');
  };
  const jira = {
    getProject: async (idOrKey) => site.projects.find((p) => p.id === String(idOrKey) || p.key === idOrKey) ?? null,
    isKeyFree: async (key) => !site.projects.some((p) => p.key === key),
    isProjectNameTaken: async (name) => site.projects.some((p) => p.name.toLowerCase() === name.toLowerCase()),
    isAdmin: async () => admin,
    createProject: async ({ key, name, description }) => {
      if (!admin) deny();
      const p = { id: id(), key, name, description };
      site.projects.push(p);
      site.projectScheme[p.id] = '100';
      writes.push(['createProject', key]);
      return { id: Number(p.id), key, self: '' };
    },
    getIssueType: async (tid) => site.issueTypes.find((t) => t.id === String(tid)) ?? null,
    listIssueTypes: async () => site.issueTypes.map((t) => ({ ...t })),
    createIssueType: async ({ name, description }) => {
      if (!admin) deny();
      if (site.issueTypes.some((t) => t.name === name)) throw new ApiError('Jira', 409, { errorMessages: ['name in use'] }, 'create');
      const t = { id: id(), name, description };
      site.issueTypes.push(t);
      writes.push(['createIssueType', name]);
      return t;
    },
    getIssueTypeScheme: async (sid) => site.schemes.find((s) => s.id === String(sid)) ?? null,
    getProjectIssueTypeScheme: async (pid) => {
      const s = site.schemes.find((x) => x.id === site.projectScheme[pid]);
      return s ? { id: s.id, name: s.name, description: s.description } : null;
    },
    getIssueTypeSchemeItems: async (sid) => site.schemes.find((s) => s.id === String(sid)).items,
    createIssueTypeScheme: async ({ name, description, issueTypeIds }) => {
      const s = { id: id(), name, description, items: [...issueTypeIds] };
      site.schemes.push(s);
      writes.push(['createIssueTypeScheme', name]);
      return { issueTypeSchemeId: s.id };
    },
    addIssueTypesToScheme: async (sid, ids) => {
      site.schemes.find((s) => s.id === sid).items.push(...ids);
      writes.push(['addIssueTypesToScheme', sid]);
    },
    assignIssueTypeScheme: async (sid, pid) => {
      site.projectScheme[pid] = sid;
      writes.push(['assignIssueTypeScheme', sid, pid]);
    },
  };
  const visible = (s) => !s.hidden;
  const confluence = {
    getSpace: async (sid) => site.spaces.filter(visible).find((s) => s.id === String(sid)) ?? null,
    getSpaceByKey: async (key) => site.spaces.filter(visible).find((s) => s.key === key) ?? null,
    createSpace: async ({ key, name, description }) => {
      if (!canCreateSpace) throw new ApiError('Confluence', 403, { message: 'no permission' }, 'create space');
      if (site.spaces.some((s) => s.key === key)) throw new ApiError('Confluence', 400, { message: 'A space with key exists' }, 'create space');
      const s = { id: id(), key, name, description, homepageId: null };
      const home = { id: id(), spaceId: s.id, title: `${name} Home`, status: 'current', parentId: null };
      s.homepageId = home.id;
      site.spaces.push(s);
      site.pages.push(home);
      writes.push(['createSpace', key]);
      return { key };
    },
    getPage: async (pid) => site.pages.find((p) => p.id === String(pid)) ?? null,
    findPage: async (spaceId, title) => site.pages.find((p) => p.spaceId === String(spaceId) && p.title === title && p.status === 'current') ?? null,
    createPage: async ({ spaceId, parentId, title, storage }) => {
      const p = { id: id(), spaceId, parentId, title, status: 'current', storage };
      site.pages.push(p);
      writes.push(['createPage', title]);
      return p;
    },
  };
  let saved = null;
  const store = {
    saves: 0,
    load: async () => (saved ? JSON.parse(saved) : null),
    save: async (state) => {
      store.saves += 1;
      saved = JSON.stringify(state);
    },
    reset: () => {
      saved = null;
    },
  };
  const deps = { jira, confluence, store, accountId: 'acc-1', now: () => '2026-12-12T00:00:00Z' };
  return { site, deps, store, writes };
}

async function runAll(deps, apply = true) {
  const out = [];
  for (const step of STEP_IDS) out.push(await runStep(step, { apply }, deps));
  return out;
}

const snapshot = (site) => JSON.stringify({
  projects: site.projects.filter((p) => !p.description?.includes(MARK)),
  types: site.issueTypes.filter((t) => !t.description?.includes(MARK)),
  schemes: site.schemes.filter((s) => s.id === '100'),
  seededProjectScheme: site.projectScheme[10000],
  spaces: site.spaces.filter((s) => !s.description?.includes(MARK)),
  pages: site.pages.filter((p) => p.spaceId === '500'),
});

describe('content helpers', () => {
  it('makes valid next keys and type names', () => {
    expect([0, 1, 2].map((a) => candidateKey('CAPA', a))).toEqual(['CAPA', 'CAPA2', 'CAPA3']);
    expect(candidateKey('ABCDEFGHIJ', 1)).toBe('ABCDEFGHI2');
    expect([0, 1, 2].map((a) => candidateTypeName('CAPA', a))).toEqual(['CAPA', 'CAPA (ClosedLoop)', 'CAPA (ClosedLoop) 2']);
  });

  it('writes the SOP template as a step table', () => {
    const html = sopTemplateStorage();
    for (const h of ['Step', 'Instruction', 'Key point', 'Reason']) expect(html).toContain(`<th><p>${h}</p></th>`);
    expect(html).toContain(MARK);
  });
});

describe('setup on a site with seeded demo data', () => {
  it('checks without writing anything', async () => {
    const { deps, writes, store } = fakeSite();
    const out = await runAll(deps, false);
    expect(writes).toEqual([]);
    expect(store.saves).toBe(0);
    expect(out[0]).toMatchObject({ status: 'todo' });
    expect(out[0].detail).toContain('CAPA2');
    expect(out[4].detail).toContain('QMS2');
  });

  it('creates everything with free keys and names and leaves seeded objects alone', async () => {
    const { site, deps, store } = fakeSite();
    const before = snapshot(site);
    const out = await runAll(deps);
    expect(out.map((r) => r.status)).toEqual(STEP_IDS.map(() => 'done'));
    const state = await store.load();
    expect(state.project.key).toBe('CAPA2');
    expect(state.issueTypes.capa.name).toBe('CAPA (ClosedLoop)');
    expect(state.issueTypes.training.name).toBe('Training task');
    expect(state.space.key).toBe('QMS2');
    expect(site.projectScheme[state.project.id]).toBe(state.scheme.id);
    expect(site.schemes.find((s) => s.id === state.scheme.id).items).toEqual([state.issueTypes.capa.id, state.issueTypes.training.id]);
    const template = site.pages.find((p) => p.title === 'SOP template');
    expect(template.parentId).toBe(state.pages.pageSops);
    expect(site.pages.find((p) => p.title === 'SOPs').parentId).toBe(state.space.homepageId);
    expect(state.created.map((c) => c.what)).toContain('confluence-space');
    expect(snapshot(site)).toBe(before);
  });

  it('changes nothing on a second run', async () => {
    const { deps, writes, store } = fakeSite();
    await runAll(deps);
    const nWrites = writes.length;
    const nSaves = store.saves;
    const out = await runAll(deps);
    expect(out.every((r) => r.status === 'done' && !r.created)).toBe(true);
    expect(writes.length).toBe(nWrites);
    expect(store.saves).toBe(nSaves);
  });

  it('adopts its own objects after the saved state is lost, without creating duplicates', async () => {
    const { deps, writes, store } = fakeSite();
    await runAll(deps);
    const keep = await store.load();
    const nWrites = writes.length;
    store.reset();
    const out = await runAll(deps);
    expect(out.map((r) => r.status)).toEqual(STEP_IDS.map(() => 'done'));
    expect(writes.length).toBe(nWrites);
    const state = await store.load();
    expect(state.project).toEqual(keep.project);
    expect(state.space.key).toBe(keep.space.key);
    expect(state.pages).toEqual(keep.pages);
  });

  it('recreates a project that was deleted', async () => {
    const { site, deps } = fakeSite();
    await runAll(deps);
    site.projects = site.projects.filter((p) => p.key !== 'CAPA2');
    const r = await runStep('project', { apply: true }, deps);
    expect(r.status).toBe('done');
    expect(r.created).toBe(true);
    expect(r.detail).toContain('CAPA2');
  });

  it('skips a space key held by a space the user cannot see', async () => {
    const { deps, store } = fakeSite({ hiddenSpaceKeys: ['QMS2'] });
    const r = await runStep('space', { apply: true }, deps);
    expect(r.status).toBe('done');
    expect((await store.load()).space.key).toBe('QMS3');
  });
});

describe('setup without enough permission', () => {
  it('blocks the Jira steps with a message for a non-admin and writes nothing', async () => {
    const { deps, writes } = fakeSite({ admin: false });
    const out = await runAll(deps);
    expect(out[0].status).toBe('blocked');
    expect(out[0].detail).toMatch(/Administer Jira/);
    expect(out[1].status).toBe('blocked');
    expect(out[3].status).toBe('waiting');
    expect(writes.filter(([w]) => !['createSpace', 'createPage'].includes(w))).toEqual([]);
  });

  it('explains a missing create-space permission', async () => {
    const { deps } = fakeSite({ canCreateSpace: false });
    const r = await runStep('space', { apply: true }, deps);
    expect(r.status).toBe('error');
    expect(r.detail).toMatch(/Create spaces/);
    const page = await runStep('pageSops', { apply: true }, deps);
    expect(page.status).toBe('waiting');
  });

  it('explains when ClosedLoop is not installed in Confluence', async () => {
    const { deps } = fakeSite();
    deps.confluence.getSpaceByKey = async () => {
      throw new ApiError('Confluence', 0, 'not installed or not reachable (boom)', 'find space');
    };
    const r = await runStep('space', { apply: false }, deps);
    expect(r.status).toBe('error');
    expect(r.detail).toMatch(/installed in Confluence/);
  });
});
