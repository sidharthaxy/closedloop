import { describe, expect, it } from 'vitest';
import { ApiError, runStep } from '../src/setup/steps.js';
import { MARK, STEP_IDS, candidateKey, candidateTypeName, sopTemplateStorage } from '../src/setup/content.js';
import { checkWorkflow, noTransitionReason } from '../src/jira/workflowCheck.js';
import { pickResolution, pickStatuses, workflowCreateBody } from '../src/jira/workflowDefinition.js';

// The shape POST /rest/api/3/workflows returns: statuses with a category, transitions GLOBAL (from
// any status), DIRECTED (links from a status) or INITIAL.
const STATUSES = [
  { statusReference: '10001', name: 'To Do', statusCategory: 'TODO' },
  { statusReference: '10002', name: 'In Progress', statusCategory: 'IN_PROGRESS' },
  { statusReference: '10003', name: 'Done', statusCategory: 'DONE' },
];
const CLEAR = [{ ruleKey: 'system:update-field', parameters: { field: 'resolution', value: '', mode: '' } }];
const transition = (id, name, to, from = null, actions = []) => ({
  id, name, toStatusReference: to, type: from ? 'DIRECTED' : 'GLOBAL', links: from ? from.map((f) => ({ fromStatusReference: f })) : [], actions,
});
function workflowResponse(transitions = [transition('11', 'To Do', '10001', null, CLEAR), transition('21', 'In Progress', '10002', null, CLEAR), transition('31', 'Done', '10003')]) {
  return {
    statuses: STATUSES,
    workflows: [{
      name: 'Task management workflow', statuses: STATUSES.map((x) => ({ statusReference: x.statusReference })),
      transitions: [{ id: '1', name: 'Create', toStatusReference: '10001', type: 'INITIAL', links: [] }, ...transitions],
    }],
  };
}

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
    // Read only (POST /rest/api/3/workflows bulk get). The default: a workflow that already works.
    readWorkflows: async () => site.workflowResponse,
    readWorkflowsByName: async (names) => ({ workflows: site.workflows.filter((w) => names.includes(w.name)) }),
    listStatuses: async () => [
      { id: '10001', name: 'To Do', statusCategory: 'TODO', scope: { type: 'GLOBAL' } },
      { id: '10002', name: 'In Progress', statusCategory: 'IN_PROGRESS', scope: { type: 'GLOBAL' } },
      { id: '10003', name: 'Done', statusCategory: 'DONE', scope: { type: 'GLOBAL' } },
    ],
    listResolutions: async () => [{ id: '10000', name: 'Done', isDefault: false }, { id: '10001', name: "Won't Do" }],
    createWorkflow: async (body) => {
      if (!admin) deny();
      const w = { id: id(), version: { id: 'v0', versionNumber: 0 }, ...body.workflows[0] };
      site.workflows.push(w);
      writes.push(['createWorkflow', w.name]);
      site.lastWorkflowBody = body;
      return { workflows: [{ id: w.id, name: w.name }] };
    },
    updateWorkflow: async (body) => {
      if (!admin) deny();
      const u = body.workflows[0];
      const w = site.workflows.find((x) => x.id === u.id);
      if (!w || u.version?.id !== w.version.id) throw new ApiError('Jira', 409, { errorMessages: ['version conflict'] }, 'update');
      Object.assign(w, { transitions: u.transitions, version: { id: `v${w.version.versionNumber + 1}`, versionNumber: w.version.versionNumber + 1 } });
      writes.push(['updateWorkflow', w.name]);
      site.lastUpdateBody = body;
    },
    getWorkflowScheme: async (sid) => site.workflowSchemes.find((s) => s.id === String(sid)) ?? null,
    createWorkflowScheme: async ({ name, description, workflowName, issueTypeIds }) => {
      if (site.workflowSchemes.some((s) => s.name === name)) throw new ApiError('Jira', 400, { errorMessages: ['A workflow scheme with this name already exists.'] }, 'create');
      const s = { id: id(), name, description, workflowName, issueTypeIds };
      site.workflowSchemes.push(s);
      writes.push(['createWorkflowScheme', name]);
      return { id: Number(s.id), name };
    },
    assignWorkflowScheme: async (sid, pid) => {
      if (site.issueCount > 0) throw new ApiError('Jira', 400, { errorMessages: ['The project has issues.'] }, 'assign');
      const scheme = site.workflowSchemes.find((s) => s.id === String(sid));
      const wf = site.workflows.find((w) => w.name === scheme.workflowName);
      site.workflowResponse = { statuses: STATUSES, workflows: [wf] };
      writes.push(['assignWorkflowScheme', sid, pid]);
    },
  };
  site.workflows = [];
  site.workflowSchemes = [];
  site.issueCount = 0;
  site.workflowResponse = workflowResponse();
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
  let n = 0;
  const deps = {
    jira, confluence, store, accountId: 'acc-1', now: () => '2026-12-12T00:00:00Z', newId: () => `rule-${(n += 1)}`,
    closeRuleKey: async () => site.ruleKey, appAccountId: async () => 'app-account-1',
  };
  site.ruleKey = 'ari:cloud:ecosystem::extension/app-1/env-1/static/capa-close-rule';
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
    expect(out.find((r) => r.id === 'space').detail).toContain('QMS2');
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

describe('the CAPA workflow check', () => {
  it('finds To Do → In Progress → Done through global or directed transitions', () => {
    const w = (t) => checkWorkflow(workflowResponse(t).workflows[0], STATUSES);
    expect(w(undefined)).toMatchObject({ ok: true, missing: [] });
    expect(w([transition('41', 'Start', '10002', ['10001']), transition('51', 'Finish', '10003', ['10002'])]).ok).toBe(true);
    // Only "Done" from To Do: nothing reaches In Progress.
    expect(w([transition('31', 'Done', '10003'), transition('41', 'Start', '10002', ['10003'])])).toMatchObject({ ok: false, missing: ['To Do → In Progress', 'Done → In Progress that clears the resolution'] });
    expect(w([transition('41', 'Start', '10002', ['10001'])])).toMatchObject({ ok: false, missing: ['In Progress → Done'] });
    const noDoing = workflowResponse([transition('31', 'Done', '10003')]);
    noDoing.workflows[0].statuses = noDoing.workflows[0].statuses.filter((x) => x.statusReference !== '10002');
    expect(checkWorkflow(noDoing.workflows[0], STATUSES).missing).toEqual(['an In Progress status']);
  });

  it('fails a workflow whose move out of Done keeps the resolution', () => {
    const w = checkWorkflow(workflowResponse([transition('21', 'In Progress', '10002'), transition('31', 'Done', '10003')]).workflows[0], STATUSES);
    expect(w).toMatchObject({ ok: false, missing: ['Done → In Progress that clears the resolution'] });
  });

  it('builds a workflow reachable from any status that sets and clears the resolution', () => {
    const body = workflowCreateBody({ name: 'W', description: MARK, statusIds: { todo: '10001', doing: null, done: '10003' }, resolutionId: '10000' });
    expect(body.statuses.map((x) => [x.id, x.name, x.statusCategory])).toEqual([['10001', 'To Do', 'TODO'], [undefined, 'In Progress', 'IN_PROGRESS'], ['10003', 'Done', 'DONE']]);
    const t = Object.fromEntries(body.workflows[0].transitions.map((x) => [x.name, x]));
    expect(t.Create.type).toBe('INITIAL');
    for (const n of ['To Do', 'In Progress', 'Done']) expect(t[n].type).toBe('GLOBAL');
    expect(t['In Progress'].actions[0].parameters).toEqual({ field: 'resolution', value: '', mode: '' });
    expect(t['To Do'].actions[0].parameters.value).toBe('');
    expect(t.Done.actions[0].parameters).toMatchObject({ field: 'resolution', value: '10000' });
    // The check accepts what the builder makes.
    const statuses = body.statuses.map((x) => ({ statusReference: x.statusReference, statusCategory: x.statusCategory }));
    expect(checkWorkflow(body.workflows[0], statuses)).toMatchObject({ ok: true });
    expect(pickStatuses([{ id: '7', name: 'In Progress', statusCategory: 'IN_PROGRESS', scope: { type: 'PROJECT' } }])).toEqual({ todo: null, doing: null, done: null });
    expect(pickResolution([{ id: '2', name: 'Fixed', isDefault: true }, { id: '3', name: 'Done' }])).toBe('3');
  });

  it('on a fresh project with a To Do/Done-only workflow, creates its own workflow and scheme and switches the project', async () => {
    const { site, deps, writes, store } = fakeSite();
    site.workflowResponse = workflowResponse([transition('31', 'Done', '10003'), transition('51', 'Reopen', '10001', ['10003'], CLEAR)]);
    const out = await runAll(deps);
    const wf = out.find((r) => r.id === 'workflow');
    expect(wf.status).toBe('done');
    const state = await store.load();
    expect(state.workflow.name).toBe(`ClosedLoop CAPA workflow (${state.project.key})`);
    expect(writes.filter((w) => ['createWorkflow', 'createWorkflowScheme', 'assignWorkflowScheme'].includes(w[0])).map((w) => w[0]))
      .toEqual(['createWorkflow', 'createWorkflowScheme', 'assignWorkflowScheme']);
    expect(site.workflowSchemes[0].issueTypeIds).toEqual([state.issueTypes.capa.id, state.issueTypes.training.id]);
    // Run again: the project's workflow now works, nothing is written.
    const before = writes.length;
    const again = await runStep('workflow', { apply: true }, deps);
    expect(again.status).toBe('done');
    expect(writes.length).toBe(before);
  });

  it('a check only says what it will create', async () => {
    const { site, deps, writes } = fakeSite();
    await runAll(deps);
    site.workflowResponse = workflowResponse([transition('31', 'Done', '10003')]);
    const before = writes.length;
    const r = await runStep('workflow', { apply: false }, deps);
    expect(r.status).toBe('todo');
    expect(r.detail).toMatch(/has no To Do → In Progress/);
    expect(r.detail).toMatch(/Will create "ClosedLoop CAPA workflow/);
    expect(writes.length).toBe(before);
  });

  it('when the project already has work items, creates only its own objects and asks an admin to switch', async () => {
    const { site, deps, writes } = fakeSite();
    await runAll(deps);
    site.workflowResponse = workflowResponse([transition('31', 'Done', '10003')]);
    site.issueCount = 3;
    const assigned = writes.filter((w) => w[0] === 'assignWorkflowScheme').length;
    const r = await runStep('workflow', { apply: true }, deps);
    expect(r.status).toBe('attention');
    expect(r.detail).toMatch(/Switch scheme/);
    expect(writes.filter((w) => w[0] === 'assignWorkflowScheme').length).toBe(assigned);
    // A second run reuses the workflow and scheme it made rather than making more.
    const n = writes.length;
    await runStep('workflow', { apply: true }, deps);
    expect(writes.length).toBe(n);
  });

  it('a fresh install gets the close rule on every move into Done, with the CAPA type and the app account', async () => {
    const { site, deps, writes, store } = fakeSite();
    const out = await runAll(deps);
    expect(out.find((r) => r.id === 'closeRule')).toMatchObject({ status: 'done', created: true });
    const state = await store.load();
    const wf = site.workflows.find((w) => w.name === state.workflow.name);
    const done = wf.transitions.filter((t) => t.toStatusReference === '10003');
    expect(done.length).toBeGreaterThan(0);
    for (const t of done) {
      const rule = t.validators.find((v) => v.ruleKey === 'forge:expression-validator');
      expect(rule.parameters).toMatchObject({ key: site.ruleKey, disabled: 'false', id: 'rule-1' });
      expect(JSON.parse(rule.parameters.config)).toEqual({ capaTypeId: state.issueTypes.capa.id, appAccountId: 'app-account-1' });
    }
    // Other transitions, statuses and post functions are untouched.
    expect(wf.transitions.find((t) => t.name === 'To Do').validators ?? []).toEqual([]);
    expect(done[0].actions[0].parameters).toMatchObject({ field: 'resolution', value: '10000' });
    // Re-running changes nothing; a new environment refreshes the key in place (same rule id).
    const n = writes.length;
    expect((await runStep('closeRule', { apply: true }, deps)).status).toBe('done');
    expect(writes.length).toBe(n);
    site.ruleKey = 'ari:cloud:ecosystem::extension/app-1/env-2/static/capa-close-rule';
    expect((await runStep('closeRule', { apply: false }, deps)).detail).toMatch(/Will refresh/);
    expect((await runStep('closeRule', { apply: true }, deps)).status).toBe('done');
    const rules = site.workflows.find((w) => w.name === state.workflow.name).transitions.filter((t) => t.toStatusReference === '10003')
      .flatMap((t) => t.validators);
    expect(rules).toHaveLength(done.length);
    expect(rules[0].parameters).toMatchObject({ key: site.ruleKey, id: 'rule-1' });
  });

  it('never edits a workflow ClosedLoop did not create: the close rule asks an admin instead', async () => {
    const { site, deps, writes } = fakeSite();
    await runAll(deps);
    site.workflowResponse = workflowResponse();
    const n = writes.length;
    const r = await runStep('closeRule', { apply: true }, deps);
    expect(r.status).toBe('attention');
    expect(r.detail).toMatch(/did not create/);
    expect(writes.length).toBe(n);
  });

  it('says why a move found no transition, with what Jira offered', () => {
    expect(noTransitionReason('To Do', 'indeterminate', [{ name: 'Done', to: { name: 'Done' } }]))
      .toBe('the workflow has no move from "To Do" to an In Progress status that you can take (Jira offers: Done)');
    expect(noTransitionReason('Closed', 'indeterminate', [])).toMatch(/Jira offers no moves from there/);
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
