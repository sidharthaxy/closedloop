// What Setup creates, by name, and the Confluence page bodies. Pure, no Forge imports.

/** Every object Setup creates carries this in its description, so ClosedLoop can tell its own. */
export const MARK = 'Created by ClosedLoop';

export const BASE = {
  projectKey: 'CAPA',
  projectName: 'ClosedLoop CAPA',
  spaceKey: 'QMS',
  spaceName: 'Quality Management (ClosedLoop)',
  issueTypes: { capa: 'CAPA', training: 'Training task' },
};

export const DESCRIPTIONS = {
  project: `${MARK}. Corrective and preventive actions that close only when the defect data shows the fix held at day 30, 60 and 90.`,
  capa: `${MARK}. A corrective and preventive action for a defect signal on one station.`,
  training: `${MARK}. Training on a changed SOP for one shift, assigned to the shift supervisor.`,
  scheme: `${MARK}. Issue types of the ClosedLoop CAPA project.`,
  workflow: `${MARK}. To Do, In Progress and Done, each reachable from any status. Done sets the resolution; leaving Done clears it.`,
  workflowScheme: `${MARK}. Uses the ClosedLoop CAPA workflow for CAPAs and training tasks.`,
  space: `${MARK}. SOPs, shift briefs and audit packs for ClosedLoop CAPAs.`,
};

/** The checklist, in the order Setup runs it. */
export const STEPS = [
  { id: 'project', label: 'Jira project for CAPAs (company-managed)' },
  { id: 'issueTypeCapa', label: 'Issue type CAPA' },
  { id: 'issueTypeTraining', label: 'Issue type Training task' },
  { id: 'issueTypeScheme', label: 'The CAPA project uses these two issue types' },
  { id: 'workflow', label: 'CAPAs and training tasks can move To Do → In Progress → Done' },
  { id: 'closeRule', label: 'A CAPA moves to Done only with proof (FIXED) or a manager’s close with a systemic cause' },
  { id: 'space', label: 'Confluence space for SOPs and briefs' },
  { id: 'pageSops', label: 'Page "SOPs"' },
  { id: 'pageShiftBriefs', label: 'Page "Shift briefs"' },
  { id: 'pageAuditPacks', label: 'Page "Audit packs"' },
  { id: 'pageSopTemplate', label: 'Page "SOP template" (step table)' },
];
export const STEP_IDS = STEPS.map((s) => s.id);

/**
 * Candidate keys: CAPA, CAPA2, CAPA3 … (Jira project keys: upper case letter then upper case letters or
 * digits, at most 10; Confluence space keys: letters and digits).
 */
export function candidateKey(base, attempt) {
  if (attempt === 0) return base;
  const suffix = String(attempt + 1);
  return `${base.slice(0, 10 - suffix.length)}${suffix}`;
}

/** Candidate names: "ClosedLoop CAPA", "ClosedLoop CAPA 2" … */
export function candidateName(base, attempt) {
  return attempt === 0 ? base : `${base} ${attempt + 1}`;
}

/** Candidate issue type names: "CAPA", "CAPA (ClosedLoop)", "CAPA (ClosedLoop) 2" … (max 60). */
export function candidateTypeName(base, attempt) {
  if (attempt === 0) return base;
  const named = `${base} (ClosedLoop)`;
  return (attempt === 1 ? named : `${named} ${attempt}`).slice(0, 60);
}

export const isOurs = (description) => typeof description === 'string' && description.includes(MARK);

// ---------- Confluence pages (storage format) ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const p = (s) => `<p>${esc(s)}</p>`;

export const PAGES = {
  pageSops: {
    title: 'SOPs',
    parent: 'home',
    body: () => [
      p(`${MARK}. One page per station SOP, each written as a step table (copy "SOP template").`),
      p('ClosedLoop reads the step table to find the step behind a defect, drafts a change to one row, and publishes a new page version only after a person approves it.'),
    ].join(''),
  },
  pageShiftBriefs: {
    title: 'Shift briefs',
    parent: 'home',
    body: () => [
      p(`${MARK}. One printable brief per approved SOP change: what changed, why (with the numbers), which step, who must be trained, and a sign-off table for the supervisor.`),
    ].join(''),
  },
  pageAuditPacks: {
    title: 'Audit packs',
    parent: 'home',
    body: () => [
      p(`${MARK}. One page per closed CAPA with the baseline, the post-fix verdicts at day 30, 60 and 90, the SOP change and the training record.`),
    ].join(''),
  },
  pageSopTemplate: {
    title: 'SOP template',
    parent: 'pageSops',
    body: sopTemplateStorage,
  },
};

/** The SOP template: a details table and the step table (step, instruction, key point, reason). */
export function sopTemplateStorage() {
  const row = (cells, header = false) => `<tr>${cells.map((c) => (header ? `<th>${p(c)}</th>` : `<td>${p(c)}</td>`)).join('')}</tr>`;
  const details = [
    ['SOP code', 'SOP-L2-S32'],
    ['Line and station', 'L2_S32'],
    ['Operation', 'Describe the operation in one line'],
    ['Owner', 'Role, not a person (for example: Line 2 process engineer)'],
  ];
  const steps = [
    ['1', 'Write one action per step, starting with a verb.', 'What to look for, feel or hear.', 'Why the step matters (quality, safety or flow).'],
    ['2', 'Pick the part from the left bin and seat it on the fixture.', 'Locating pin fully engaged; no gap.', 'A part off the pin is drilled out of position.'],
    ['3', 'Run the nutrunner until it stops and the light turns green.', 'Green light, not just a click.', 'Under-torque joints loosen in the field.'],
  ];
  return [
    p(`${MARK}. Copy this page under "SOPs" for each station and rename it, for example "SOP-L2-S32 Door hinge bolting".`),
    p('Keep the step table columns as they are: ClosedLoop reads them, proposes changes one row at a time, and shows the change as before/after rows.'),
    `<table><tbody>${details.map((d) => row(d)).join('')}</tbody></table>`,
    '<h2>Steps</h2>',
    `<table><tbody>${row(['Step', 'Instruction', 'Key point', 'Reason'], true)}${steps.map((s) => row(s)).join('')}</tbody></table>`,
  ].join('');
}
