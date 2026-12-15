// Setup steps (M3): check, and on request create, the Jira project, issue types and issue type
// scheme, and the Confluence space and pages ClosedLoop needs.
//
// Rules (CLAUDE.md, guide 6.2/6.3, Sidhartha's M3 brief):
// - Never modify or delete anything ClosedLoop did not create. An object is ClosedLoop's if its id is
//   recorded in settings, or its description carries MARK (it was created by ClosedLoop on this site,
//   perhaps before a reinstall). Anything else is left alone; if it holds the key or name ClosedLoop
//   wanted, Setup picks the next free one (CAPA2, QMS2, "CAPA (ClosedLoop)") and records the choice.
// - Running Setup twice changes nothing the second time: every step first finds its recorded object
//   and only writes when something is missing.
// - Checks never write. Each step is one resolver call, made as the user (asUser), so it stays well
//   under the resolver time limit and Jira/Confluence apply the user's own permissions.
//
// deps = { jira, confluence, store, accountId, now }: jira and confluence are the REST adapters in
// src/jira/setup.js and src/confluence/setup.js (or fakes in tests); store loads and saves the
// setup state in settings.

import { randomUUID } from 'node:crypto';
import { ApiError } from '../lib/apiError.js';
import { checkWorkflows } from '../jira/workflowCheck.js';
import {
  checkCloseRule, closeRuleUpdateBody, doneTransitions, pickResolution, pickStatuses, workflowCreateBody,
} from '../jira/workflowDefinition.js';
import {
  BASE, DESCRIPTIONS, PAGES, STEPS, candidateKey, candidateName, candidateTypeName, isOurs,
} from './content.js';

export { ApiError };

const MAX_ATTEMPTS = 20;
const LABELS = Object.fromEntries(STEPS.map((s) => [s.id, s.label]));

const done = (detail, extra = {}) => ({ status: 'done', detail, ...extra });
const todo = (detail) => ({ status: 'todo', detail });
const blocked = (detail) => ({ status: 'blocked', detail });
const waiting = (detail) => ({ status: 'waiting', detail });
const attention = (detail) => ({ status: 'attention', detail });

const ADMIN_NEEDED = 'Needs the Jira administrator permission (Administer Jira). Ask a Jira admin to open this tab and click "Set up ClosedLoop".';

/** Turns an API failure into a message that says what the user should do. */
export function explain(e, stepId) {
  if (!(e instanceof ApiError)) return `Unexpected error: ${e?.message ?? e}. Try again; if it repeats, check forge logs.`;
  const confluence = e.product === 'Confluence';
  const text = `${e.message}`.toLowerCase();
  if (confluence && (text.includes('not installed') || text.includes('installation') || e.status === 401)) {
    return 'ClosedLoop cannot reach Confluence on this site. Make sure the site has Confluence and that ClosedLoop is installed in Confluence as well as Jira, then run Setup again.';
  }
  if (confluence && stepId === 'space' && (e.status === 403 || e.status === 404)) {
    return 'Needs permission to create spaces in Confluence. Ask a Confluence admin to give you "Create spaces" (or to run Setup), then run it again.';
  }
  if (confluence && (e.status === 403 || e.status === 404)) {
    return 'Needs permission to add pages in the ClosedLoop space. Ask a Confluence admin, then run Setup again.';
  }
  if (!confluence && (e.status === 401 || e.status === 403)) return ADMIN_NEEDED;
  return `${e.message}. Nothing else was changed; run Setup again, and if it repeats, check forge logs.`;
}

function record(state, what, obj, now) {
  state.created = state.created ?? [];
  state.created.push({ what, ...obj, at: now() });
}

// ---------- Jira ----------

async function stepProject(state, apply, { jira, accountId, now }) {
  let note = '';
  if (state.project?.id) {
    const p = await jira.getProject(state.project.id);
    if (p) {
      state.project = { id: String(p.id), key: p.key, name: p.name };
      return done(`${p.name} (key ${p.key})`, { link: `/jira/core/projects/${p.key}` });
    }
    note = 'The project ClosedLoop created earlier is gone. ';
    state.project = null;
  }

  // Walk CAPA, CAPA2 … : adopt a project ClosedLoop made before; skip keys anyone else holds.
  const skipped = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const key = candidateKey(BASE.projectKey, attempt);
    const existing = await jira.getProject(key);
    if (existing) {
      if (isOurs(existing.description)) {
        state.project = { id: String(existing.id), key: existing.key, name: existing.name };
        return done(`${existing.name} (key ${existing.key}), found from an earlier setup`, { link: `/jira/core/projects/${existing.key}` });
      }
      skipped.push(key);
      continue;
    }
    if (!(await jira.isKeyFree(key))) {
      skipped.push(key);
      continue;
    }
    const why = skipped.length ? ` (${skipped.join(', ')} ${skipped.length === 1 ? 'is' : 'are'} already used on this site)` : '';
    if (!apply) {
      if (!(await jira.isAdmin())) return blocked(`${note}Missing. ${ADMIN_NEEDED}`);
      return todo(`${note}Will create a company-managed project with key ${key}${why}.`);
    }
    if (!(await jira.isAdmin())) return blocked(ADMIN_NEEDED);
    let name;
    for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
      name = candidateName(BASE.projectName, n);
      if (!(await jira.isProjectNameTaken(name))) break;
    }
    try {
      const created = await jira.createProject({ key, name, description: DESCRIPTIONS.project, leadAccountId: accountId });
      state.project = { id: String(created.id), key: created.key ?? key, name };
      record(state, 'jira-project', state.project, now);
      return done(`Created ${name} (key ${state.project.key})${why}`, { created: true, link: `/jira/core/projects/${state.project.key}` });
    } catch (e) {
      // Someone took the key between the check and the create: try the next one.
      if (e instanceof ApiError && e.status === 400 && e.body?.errors?.projectKey) {
        skipped.push(key);
        continue;
      }
      throw e;
    }
  }
  return { status: 'error', detail: `No free project key found from ${BASE.projectKey} to ${candidateKey(BASE.projectKey, MAX_ATTEMPTS - 1)}.` };
}

async function stepIssueType(which, state, apply, { jira, now }) {
  const base = BASE.issueTypes[which];
  state.issueTypes = state.issueTypes ?? {};
  let note = '';
  const rec = state.issueTypes[which];
  if (rec?.id) {
    const t = await jira.getIssueType(rec.id);
    if (t) {
      state.issueTypes[which] = { id: String(t.id), name: t.name };
      return done(`"${t.name}"`);
    }
    note = `The issue type ClosedLoop created earlier is gone. `;
    delete state.issueTypes[which];
  }
  // Only global (company-managed) types matter; team-managed types have a scope.
  let types = (await jira.listIssueTypes()).filter((t) => !t.scope);
  const skipped = [];
  const retried = new Set();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const name = candidateTypeName(base, attempt);
    const existing = types.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (isOurs(existing.description) && !existing.subtask) {
        state.issueTypes[which] = { id: String(existing.id), name: existing.name };
        return done(`"${existing.name}", found from an earlier setup`);
      }
      skipped.push(name);
      continue;
    }
    const why = skipped.length ? ` ("${skipped.join('", "')}" already exists and is not ClosedLoop's)` : '';
    if (!apply) {
      if (!(await jira.isAdmin())) return blocked(`${note}Missing. ${ADMIN_NEEDED}`);
      return todo(`${note}Will create issue type "${name}"${why}.`);
    }
    if (!(await jira.isAdmin())) return blocked(ADMIN_NEEDED);
    try {
      const t = await jira.createIssueType({ name, description: DESCRIPTIONS[which] });
      state.issueTypes[which] = { id: String(t.id), name: t.name ?? name };
      record(state, 'jira-issue-type', state.issueTypes[which], now);
      return done(`Created "${state.issueTypes[which].name}"${why}`, { created: true });
    } catch (e) {
      // 409: the name is in use by a type this user could not see in the list. Re-read the list
      // once and look at the same name again; if it is still unexplained, move to the next name.
      if (e instanceof ApiError && e.status === 409) {
        if (!retried.has(name)) {
          retried.add(name);
          types = (await jira.listIssueTypes()).filter((t) => !t.scope);
          attempt -= 1;
        } else skipped.push(name);
        continue;
      }
      throw e;
    }
  }
  return { status: 'error', detail: `No free issue type name found for "${base}".` };
}

async function stepIssueTypeScheme(state, apply, { jira, now }) {
  const project = state.project;
  const capa = state.issueTypes?.capa;
  const training = state.issueTypes?.training;
  const waits = [!project?.id && 'the project', !capa?.id && 'issue type CAPA', !training?.id && 'issue type Training task'].filter(Boolean);
  if (waits.length) return waiting(`Waits for ${waits.join(', ')}.`);
  const typeIds = [capa.id, training.id];

  let schemeId = state.scheme?.id ?? null;
  if (schemeId && !(await jira.getIssueTypeScheme(schemeId))) {
    schemeId = null;
    state.scheme = null;
  }
  const current = await jira.getProjectIssueTypeScheme(project.id);
  if (!schemeId && current && isOurs(current.description)) {
    schemeId = String(current.id);
    state.scheme = { id: schemeId, name: current.name };
  }

  let toAdd = [];
  if (schemeId) {
    const items = new Set((await jira.getIssueTypeSchemeItems(schemeId)).map(String));
    toAdd = typeIds.filter((id) => !items.has(id));
  }
  const needsAssign = !schemeId || String(current?.id) !== String(schemeId);
  if (schemeId && !toAdd.length && !needsAssign) {
    return done(`Project ${project.key} uses "${state.scheme?.name ?? 'ClosedLoop issue types'}" (${capa.name}, ${training.name})`);
  }
  if (!apply) {
    const what = [!schemeId && 'create a ClosedLoop issue type scheme', toAdd.length && 'add the missing issue types to it', needsAssign && `make project ${project.key} use it`].filter(Boolean);
    return todo(`Will ${what.join(', then ')}.`);
  }
  if (!(await jira.isAdmin())) return blocked(ADMIN_NEEDED);
  let created = false;
  if (!schemeId) {
    for (let n = 0; n < MAX_ATTEMPTS && !schemeId; n += 1) {
      const name = candidateName(`ClosedLoop issue types (${project.key})`, n);
      try {
        const r = await jira.createIssueTypeScheme({ name, description: DESCRIPTIONS.scheme, issueTypeIds: typeIds, defaultIssueTypeId: capa.id });
        schemeId = String(r.issueTypeSchemeId);
        state.scheme = { id: schemeId, name };
        record(state, 'jira-issue-type-scheme', state.scheme, now);
        created = true;
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 400 && /name/i.test(e.message))) throw e;
      }
    }
  } else if (toAdd.length) {
    await jira.addIssueTypesToScheme(schemeId, toAdd);
  }
  if (needsAssign || created) await jira.assignIssueTypeScheme(schemeId, project.id);
  return done(`Project ${project.key} now uses "${state.scheme.name}" (${capa.name}, ${training.name})`, { created: true });
}

/** ClosedLoop's own workflow: found by its recorded name, or created under the next free name. */
async function ensureOwnWorkflow(state, { jira, now }) {
  const project = state.project;
  if (state.workflow?.name) {
    const r = await jira.readWorkflowsByName([state.workflow.name]);
    if ((r?.workflows ?? []).some((w) => w.name === state.workflow.name && isOurs(w.description))) return false;
    state.workflow = null;
  }
  const statusIds = pickStatuses(await jira.listStatuses());
  const resolutionId = pickResolution(await jira.listResolutions());
  for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
    const name = candidateName(`ClosedLoop CAPA workflow (${project.key})`, n);
    const existing = await jira.readWorkflowsByName([name]);
    const found = (existing?.workflows ?? []).find((w) => w.name === name);
    if (found) {
      // Made by ClosedLoop before (a reinstall): use it. Anyone else's: next name.
      if (isOurs(found.description)) {
        state.workflow = { id: String(found.id), name };
        return false;
      }
      continue;
    }
    const r = await jira.createWorkflow(workflowCreateBody({ name, description: DESCRIPTIONS.workflow, statusIds, resolutionId }));
    state.workflow = { id: String(r?.workflows?.[0]?.id ?? ''), name };
    record(state, 'jira-workflow', state.workflow, now);
    return true;
  }
  throw new Error(`no free workflow name from "ClosedLoop CAPA workflow (${project.key})"`);
}

/** ClosedLoop's own workflow scheme, mapping CAPA and Training task to its workflow. */
async function ensureOwnWorkflowScheme(state, typeIds, { jira, now }) {
  const project = state.project;
  if (state.workflowScheme?.id) {
    const s = await jira.getWorkflowScheme(state.workflowScheme.id);
    if (s && isOurs(s.description)) return false;
    state.workflowScheme = null;
  }
  for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
    const name = candidateName(`ClosedLoop CAPA workflow scheme (${project.key})`, n);
    try {
      const r = await jira.createWorkflowScheme({ name, description: DESCRIPTIONS.workflowScheme, workflowName: state.workflow.name, issueTypeIds: typeIds });
      state.workflowScheme = { id: String(r.id), name };
      record(state, 'jira-workflow-scheme', state.workflowScheme, now);
      return true;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 400 && /name|exists|unique/i.test(e.message))) throw e;
    }
  }
  throw new Error(`no free workflow scheme name from "ClosedLoop CAPA workflow scheme (${project.key})"`);
}

/**
 * Approval moves a CAPA To Do -> In Progress, a day-60 reopen Done -> In Progress (clearing the
 * resolution), a proved fix -> Done, a trained shift its task -> Done. If the project's workflow
 * cannot, Setup creates ClosedLoop's own workflow and workflow scheme and makes the project, which
 * ClosedLoop created, use them. It never edits a workflow or scheme it did not create: the template's
 * scheme is left as it is. Jira switches a project's scheme only while it has no work items, which is
 * always true on a fresh install; otherwise a Jira admin switches it (or fixes the workflow) by hand.
 */
async function stepWorkflow(state, apply, deps) {
  const { jira } = deps;
  const project = state.project;
  const capa = state.issueTypes?.capa;
  const training = state.issueTypes?.training;
  const waits = [!project?.id && 'the project', !capa?.id && 'issue type CAPA', !training?.id && 'issue type Training task'].filter(Boolean);
  if (waits.length) return waiting(`Waits for ${waits.join(', ')}.`);
  const typeIds = [capa.id, training.id];
  let response;
  try {
    response = await jira.readWorkflows(project.id, typeIds);
  } catch (e) {
    if (e instanceof ApiError && [401, 403].includes(e.status)) {
      return blocked('Reading the project workflow needs Administer Jira. ClosedLoop still works; the CAPA panel says when it cannot move a CAPA.');
    }
    throw e;
  }
  const { ok, results } = checkWorkflows(response);
  const names = [...new Set(results.map((r) => `"${r.name}"`))].join(', ');
  // M9: the close rule lives on ClosedLoop's own workflow, so a project that works on someone else's
  // workflow (a template's) is switched too, while Jira allows it (no work items yet).
  const flows = response?.workflows ?? [];
  const ours = flows.length > 0 && flows.every((w) => isOurs(w.description));
  if (ours && !state.workflow?.name) state.workflow = { id: String(flows[0].id ?? ''), name: flows[0].name };
  if (ok && ours) return done(`${names}: To Do → In Progress → Done; reopening clears the resolution`);
  const bad = [...new Set(results.filter((r) => !r.ok).map((r) => `"${r.name}" has no ${r.missing.join(' and no ')}`))].join('; ');
  const problem = !results.length ? `Jira returned no workflow for project ${project.key}.`
    : ok ? `${names} works, but ClosedLoop's close rule (proof or a systemic cause before Done) needs ClosedLoop's own workflow.`
      : `${bad}.`;
  const plan = `ClosedLoop CAPA workflow (${project.key})`;
  if (!apply) {
    if (!(await jira.isAdmin())) return blocked(`${problem} ${ADMIN_NEEDED}`);
    return todo(`${problem} Will create "${plan}" (To Do, In Progress, Done, each reachable from any status; Done sets the resolution, leaving Done clears it) with its own workflow scheme, and make project ${project.key} use it.`);
  }
  if (!(await jira.isAdmin())) return blocked(ADMIN_NEEDED);
  await ensureOwnWorkflow(state, deps);
  await ensureOwnWorkflowScheme(state, typeIds, deps);
  try {
    await jira.assignWorkflowScheme(state.workflowScheme.id, project.id);
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) {
      return attention(`${problem} ClosedLoop created "${state.workflow.name}" and the workflow scheme "${state.workflowScheme.name}", but Jira switches a project's scheme only while it has no work items, and ${project.key} has some. A Jira admin can switch it in Project settings (${project.key}) → Workflows → Switch scheme. ClosedLoop changes nothing else.`);
    }
    throw e;
  }
  return done(`Project ${project.key} now uses "${state.workflow.name}": To Do → In Progress → Done; reopening clears the resolution`, { created: true });
}

/**
 * M9: the close rule (jira:workflowValidator "capa-close-rule") on every transition into Done of
 * ClosedLoop's own workflow, with config { capaTypeId, appAccountId }. Re-running Setup adds it to an
 * install made before M9, and refreshes its key or config (a new environment, a new CAPA type id).
 * A workflow ClosedLoop did not create is never edited: the CAPA panel and the daily check still
 * enforce the rule, and Setup says how a Jira admin can add the validator by hand.
 */
async function stepCloseRule(state, apply, deps) {
  const { jira } = deps;
  const project = state.project;
  const capa = state.issueTypes?.capa;
  if (!project?.id || !capa?.id) return waiting('Waits for the project and issue type CAPA.');
  let response;
  try {
    response = await jira.readWorkflows(project.id, [capa.id]);
  } catch (e) {
    if (e instanceof ApiError && [401, 403].includes(e.status)) return blocked(`Reading the CAPA workflow needs Administer Jira. ${ADMIN_NEEDED}`);
    throw e;
  }
  const workflow = response?.workflows?.[0];
  if (!workflow) return waiting(`Jira returned no workflow for CAPAs in ${project.key}.`);
  const ours = isOurs(workflow.description);
  const manual = 'The CAPA panel’s Close button and the daily check still enforce the rule.';
  if (!ours) {
    return attention(`Project ${project.key} uses "${workflow.name}", which ClosedLoop did not create, so ClosedLoop does not change it. ${manual} A Jira admin can add the validator "ClosedLoop – proof or systemic cause required" to its transitions into Done.`);
  }
  if (!doneTransitions(workflow, response.statuses).length) return attention(`"${workflow.name}" has no transition into Done. Run the workflow step first.`);
  const target = { key: await deps.closeRuleKey(), config: { capaTypeId: String(capa.id), appAccountId: await deps.appAccountId() } };
  const check = checkCloseRule(workflow, response.statuses, target);
  if (check.ok) return done(`"${workflow.name}": every move into Done needs a FIXED verdict or a manager’s close with a systemic cause; "operator error" alone never qualifies`);
  const what = check.missing.length ? 'add' : 'refresh';
  if (!apply) {
    if (!(await jira.isAdmin())) return blocked(`${manual} ${ADMIN_NEEDED}`);
    return todo(`Will ${what} the ClosedLoop close rule on "${workflow.name}" (moves into Done: ${[...check.missing, ...check.stale].join(', ')}).`);
  }
  if (!(await jira.isAdmin())) return blocked(ADMIN_NEEDED);
  await jira.updateWorkflow(closeRuleUpdateBody(workflow, response.statuses, { ...target, ruleId: deps.newId() }));
  const after = await jira.readWorkflows(project.id, [capa.id]);
  const recheck = checkCloseRule(after?.workflows?.[0] ?? {}, after?.statuses, target);
  if (!recheck.ok) return attention(`Jira accepted the change to "${workflow.name}" but the close rule is not on ${[...recheck.missing, ...recheck.stale].join(', ')} yet. Run Setup again in a minute.`);
  return done(`Added the ClosedLoop close rule to "${workflow.name}": every move into Done needs a FIXED verdict or a manager’s close with a systemic cause`, { created: true });
}

// ---------- Confluence ----------

const spaceLink = (key) => `/wiki/spaces/${key}`;

async function stepSpace(state, apply, { confluence, now }) {
  let note = '';
  if (state.space?.id) {
    const s = await confluence.getSpace(state.space.id);
    if (s) {
      state.space = { id: String(s.id), key: s.key, name: s.name, homepageId: s.homepageId ? String(s.homepageId) : null };
      return done(`${s.name} (key ${s.key})`, { link: spaceLink(s.key) });
    }
    note = 'The space ClosedLoop created earlier is gone. ';
    state.space = null;
    state.pages = {};
  }
  const skipped = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const key = candidateKey(BASE.spaceKey, attempt);
    const existing = await confluence.getSpaceByKey(key);
    if (existing) {
      if (isOurs(existing.description)) {
        state.space = { id: String(existing.id), key: existing.key, name: existing.name, homepageId: existing.homepageId ? String(existing.homepageId) : null };
        return done(`${existing.name} (key ${existing.key}), found from an earlier setup`, { link: spaceLink(existing.key) });
      }
      skipped.push(key);
      continue;
    }
    const name = candidateName(BASE.spaceName, attempt);
    const why = skipped.length ? ` (${skipped.join(', ')} ${skipped.length === 1 ? 'is' : 'are'} already used on this site)` : '';
    if (!apply) return todo(`${note}Will create space "${name}" with key ${key}${why}.`);
    try {
      await confluence.createSpace({ key, name, description: DESCRIPTIONS.space });
    } catch (e) {
      // A key can be taken by a space the user cannot see; Confluence then refuses it. Try the next.
      if (e instanceof ApiError && e.status === 400 && /key|exists/i.test(e.message)) {
        skipped.push(key);
        continue;
      }
      throw e;
    }
    const s = await confluence.getSpaceByKey(key);
    if (!s) throw new Error(`space ${key} was created but cannot be read back`);
    state.space = { id: String(s.id), key: s.key, name: s.name, homepageId: s.homepageId ? String(s.homepageId) : null };
    record(state, 'confluence-space', { id: state.space.id, key: state.space.key, name: state.space.name }, now);
    return done(`Created ${s.name} (key ${s.key})${why}`, { created: true, link: spaceLink(s.key) });
  }
  return { status: 'error', detail: `No free space key found from ${BASE.spaceKey} to ${candidateKey(BASE.spaceKey, MAX_ATTEMPTS - 1)}.` };
}

async function stepPage(stepId, state, apply, { confluence, now }) {
  const def = PAGES[stepId];
  const space = state.space;
  if (!space?.id) return waiting('Waits for the Confluence space.');
  let parentId;
  if (def.parent === 'home') parentId = space.homepageId ?? undefined;
  else {
    parentId = state.pages?.[def.parent];
    if (!parentId) return waiting(`Waits for page "${PAGES[def.parent].title}".`);
  }
  state.pages = state.pages ?? {};
  const link = (id) => `/wiki/spaces/${space.key}/pages/${id}`;
  let note = '';
  const id = state.pages[stepId];
  if (id) {
    const page = await confluence.getPage(id);
    if (page && page.status === 'current') return done(`"${page.title}" in ${space.key}`, { link: link(page.id) });
    note = 'The page ClosedLoop created earlier is gone. ';
    delete state.pages[stepId];
  }
  // Inside ClosedLoop's own space, a page with the expected title is ClosedLoop's.
  const found = await confluence.findPage(space.id, def.title);
  if (found) {
    state.pages[stepId] = String(found.id);
    return done(`"${found.title}" in ${space.key}, found from an earlier setup`, { link: link(found.id) });
  }
  if (!apply) return todo(`${note}Will create page "${def.title}" in ${space.key}.`);
  const page = await confluence.createPage({ spaceId: space.id, parentId, title: def.title, storage: def.body() });
  state.pages[stepId] = String(page.id);
  record(state, 'confluence-page', { id: String(page.id), name: def.title, spaceKey: space.key }, now);
  return done(`Created "${def.title}" in ${space.key}`, { created: true, link: link(page.id) });
}

const STEP_FNS = {
  project: stepProject,
  issueTypeCapa: (s, a, d) => stepIssueType('capa', s, a, d),
  issueTypeTraining: (s, a, d) => stepIssueType('training', s, a, d),
  issueTypeScheme: stepIssueTypeScheme,
  workflow: stepWorkflow,
  closeRule: stepCloseRule,
  space: stepSpace,
  pageSops: (s, a, d) => stepPage('pageSops', s, a, d),
  pageShiftBriefs: (s, a, d) => stepPage('pageShiftBriefs', s, a, d),
  pageAuditPacks: (s, a, d) => stepPage('pageAuditPacks', s, a, d),
  pageSopTemplate: (s, a, d) => stepPage('pageSopTemplate', s, a, d),
};

/**
 * Runs one step. apply=false only checks; apply=true creates what is missing. The setup state is
 * saved only if the step changed it. Returns { id, label, status, detail, created?, link? } where
 * status is done | todo | waiting (on an earlier step) | blocked (needs a permission) | attention (a
 * Jira admin should change something ClosedLoop will not) | error.
 */
export async function runStep(stepId, { apply }, deps) {
  const fn = STEP_FNS[stepId];
  if (!fn) return { id: stepId, label: stepId, status: 'error', detail: 'Unknown setup step.' };
  const full = { now: () => new Date().toISOString(), newId: () => randomUUID(), ...deps };
  const state = (await full.store.load()) ?? {};
  const before = JSON.stringify(state);
  let result;
  try {
    result = await fn(state, apply, full);
  } catch (e) {
    console.error(`[setup] step ${stepId} failed: ${e?.message ?? e}`);
    result = { status: 'error', detail: explain(e, stepId) };
  }
  // A check never writes, not even settings; a run saves only what it changed.
  if (apply && JSON.stringify(state) !== before) await full.store.save(state);
  return { id: stepId, label: LABELS[stepId], ...result };
}
