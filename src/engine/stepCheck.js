// Which SOP step is behind a defect code, and does that step give the operator a check for it?
// Pure: no Forge imports. Used by propose-root-cause (a step with no check is a METHOD problem
// first: training people on a step that gives them nothing to check cannot fix it) and returned by
// get-sop-steps so the agent can say why.

// Words in a defect code that say how it failed, not what failed: they do not find a step.
const GENERIC = new Set(['LOW', 'HIGH', 'MISSING', 'FAIL', 'FAILED', 'QC', 'DEFECT', 'BAD', 'NG', 'WRONG', 'OVER', 'UNDER', 'NOT', 'NO', 'OUT', 'OF']);

// Words that name the same operation as a code word (one level, kept short on purpose).
const RELATED = {
  TORQUE: ['torque', 'nutrunner', 'tighten', 'bolt', 'click', 'wrench'],
  CLIP: ['clip', 'snap', 'latch'],
  SEAL: ['seal', 'sealant', 'bead', 'gasket'],
  WELD: ['weld', 'spot', 'nugget'],
  GAP: ['gap', 'flush', 'shim'],
  LEAK: ['leak', 'seal', 'pressure'],
  SCRATCH: ['scratch', 'paint', 'surface'],
  LABEL: ['label', 'barcode', 'sticker'],
};

// A check the operator can act on: a value with a unit, or a measuring / verifying word.
const CHECK = /(\b\d+(?:[.,]\d+)?\s*(?:nm|n·m|n\.m|mm|cm|kg|g|n|bar|psi|kpa|°c|deg|s)\b)|\b(check|checks|checked|verify|verified|measure|measured|gauge|reading|inspect|inspected|confirm|confirmed|tolerance|within|spec|specification|interlock|sensor|go\/no-go|poka[- ]?yoke)\b/i;

const words = (s) => String(s ?? '').toLowerCase();

/** The words that find a defect code's step: { primary: from the code, related: same operation }. */
export function defectWords(defectCode) {
  const parts = String(defectCode ?? '').toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length > 2 && !GENERIC.has(w));
  const primary = parts.map((w) => w.toLowerCase());
  const related = [...new Set(parts.flatMap((w) => RELATED[w] ?? []))].filter((w) => !primary.includes(w));
  return { primary, related };
}

const hits = (text, list) => list.filter((w) => words(text).includes(w)).length;

/** True when the step's instruction or key point gives a value or a check the operator can act on. */
export const stepHasCheck = (step) => CHECK.test(`${step.instruction ?? ''} ${step.keyPoint ?? ''}`);

/**
 * { defectCode, step: { stepNo, instruction, keyPoint } | null, hasCheck, matchedOn, candidates, reason }.
 * The step is the one the caller names (stepNo) or the best match on the code's words: instruction
 * counts double, words from the code itself count double. step is null when no step matches (for
 * example QC_FAIL, which names no operation): then nothing is concluded.
 */
export function stepCheck(steps, defectCode, stepNo = null) {
  const { primary, related } = defectWords(defectCode);
  const score = (s) => {
    const w = (t) => 2 * hits(t, primary) + hits(t, related);
    return 2 * w(s.instruction) + w(s.keyPoint) + w(s.reason);
  };
  const scored = (steps ?? []).map((s) => ({ s, n: score(s) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || a.s.stepNo - b.s.stepNo);
  const named = stepNo !== null && stepNo !== undefined ? (steps ?? []).find((s) => s.stepNo === Number(stepNo)) : null;
  const pick = named ?? scored[0]?.s ?? null;
  const what = primary[0] ?? null;
  if (!pick) {
    return { defectCode, step: null, hasCheck: null, matchedOn: null, candidates: [], reason: `No SOP step mentions ${what ?? 'this defect'}, so ClosedLoop cannot tell whether a check is missing.` };
  }
  const hasCheck = stepHasCheck(pick);
  return {
    defectCode,
    step: { stepNo: pick.stepNo, instruction: pick.instruction, keyPoint: pick.keyPoint },
    hasCheck,
    matchedOn: named ? 'the step named' : `words from ${defectCode}: ${[...primary, ...related].join(', ')}`,
    candidates: scored.slice(0, 3).map((x) => x.s.stepNo),
    reason: hasCheck
      ? `Step ${pick.stepNo} gives the operator a check ("${pick.keyPoint || pick.instruction}").`
      : `Step ${pick.stepNo} gives no ${what ?? 'measurable'} value or check: "${pick.instruction}"${pick.keyPoint ? ` with key point "${pick.keyPoint}"` : ''}.`,
  };
}

/**
 * The METHOD_FIRST rule: TRAINING is refused while the defect's step has no check, because people
 * trained on a step that gives them nothing to check still cannot see when it goes wrong.
 * Returns null (fine) or { code, message, step }.
 */
export function methodFirst(category, check, sopCode) {
  if (category !== 'TRAINING' || !check?.step || check.hasCheck !== false) return null;
  const { stepNo, instruction } = check.step;
  const what = defectWords(check.defectCode).primary[0] ?? 'measurable';
  return {
    code: 'METHOD_FIRST',
    message: `Step ${stepNo} of ${sopCode ?? 'the SOP'} ("${instruction}") gives no ${what} value or check, so training alone can't fix it: people trained on that step still have nothing to check. Propose METHOD (add the check to step ${stepNo}); training on the new version follows once a person approves the change.`,
    step: { stepNo, instruction },
  };
}
