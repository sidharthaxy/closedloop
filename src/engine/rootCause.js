// Root-cause guardrails for the agent's propose-root-cause action (M5). Pure: no Forge imports.
//
// Enforced in code, not only in the prompt:
// - "Operator error" or "human error" is never accepted without a systemic cause: what in the SOP,
//   training, equipment, design or organisation let the error happen (8D / ICAM).
// - A systemic cause that only restates blame ("operator was careless") is rejected for any category.
// - After a reopen, a cause already tried is rejected. A cause closed as operator error counts as
//   "training alone" tried: the usual fix for it is a refresher, which is what did not hold.
// - "Training alone" (category TRAINING) cannot be proposed twice for the same CAPA.
// - No operator id (OP-1234) in any text: name stations and steps, never people.

export const CATEGORIES = Object.freeze({
  METHOD: 'The SOP or work method (a step is missing, unclear or wrong)',
  TRAINING: 'Training alone (people not trained on the current SOP)',
  EQUIPMENT: 'Equipment, tooling or fixture',
  DESIGN: 'Product or process design',
  MATERIAL: 'Incoming material or parts',
  MEASUREMENT: 'Measurement or inspection method',
  ENVIRONMENT: 'Work environment (light, heat, noise, layout)',
  ORGANISATIONAL: 'Organisation: staffing, shift handover, pace, supervision',
  OPERATOR_ERROR: 'Operator error (needs a systemic cause)',
  HUMAN_ERROR: 'Human error (needs a systemic cause)',
});

const HUMAN = new Set(['OPERATOR_ERROR', 'HUMAN_ERROR']);
export const isHumanCategory = (c) => HUMAN.has(c);

const SYNONYMS = [
  [/^(method|sop|procedure|work ?instruction|process|man ?method)$/, 'METHOD'],
  [/^(training|training gap|retraining|refresher|skills?)$/, 'TRAINING'],
  [/^(equipment|machine|machinery|tool|tooling|fixture|maintenance)$/, 'EQUIPMENT'],
  [/^(design|product design|process design)$/, 'DESIGN'],
  [/^(material|materials|parts|supplier|incoming material)$/, 'MATERIAL'],
  [/^(measurement|inspection|gauge|gauging)$/, 'MEASUREMENT'],
  [/^(environment|mother ?nature|workplace)$/, 'ENVIRONMENT'],
  [/^(organisational|organizational|organisation|organization|management|supervision|staffing)$/, 'ORGANISATIONAL'],
  [/^(operator|operator error|operator mistake)$/, 'OPERATOR_ERROR'],
  [/^(human|human error|human factor|people|man|manpower)$/, 'HUMAN_ERROR'],
];

/** "operator error", "Operator_Error", "SOP" ... -> a CATEGORIES key, or null. */
export function normalizeCategory(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase().replace(/[\s-]+/g, '_');
  if (CATEGORIES[upper]) return upper;
  const low = raw.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  for (const [re, cat] of SYNONYMS) if (re.test(low)) return cat;
  return null;
}

// Phrases that blame a person instead of naming a system cause.
const BLAME = [
  /\b(operator|worker|employee|associate|person)s?\b[^.]{0,40}\b(careless|negligent|lazy|inattentive|not paying attention|distracted|sloppy|did not care|didn't care)\b/i,
  /\b(careless|carelessness|negligence|laziness|inattention|lack of attention|complacency)\b/i,
  /^\s*(operator|human)\s+(error|mistake)\s*\.?\s*$/i,
  /\bblame\b/i,
];
const SYSTEM_WORDS = /\b(sop|step|procedure|instruction|training|trained|tool|torque|fixture|gauge|machine|equipment|design|poka|error.?proof|check|light|layout|material|supplier|handover|shift|staffing|pace|supervis|version|calibrat|maintenance|sensor|interlock|visual|standard)\w*/i;

/** True if the text blames a person ("operator error", "careless", "blame"). */
export const blames = (text) => BLAME.some((re) => re.test(String(text ?? '')));

/** True if a cause text only blames a person (or names no system element at all). */
export function blameOnly(text) {
  const t = String(text ?? '').trim();
  if (t.length < 20) return true;
  if (BLAME.some((re) => re.test(t))) return true;
  return !SYSTEM_WORDS.test(t);
}

export const OPERATOR_ID = /\bOP[-_ ]?\d{2,}\b/i;
export const mentionsOperatorId = (text) => OPERATOR_ID.test(String(text ?? ''));

// The agent's own instructions stay internal: no "Rule 9", "per my instructions", "system prompt",
// and no action error codes or result field names in text people read (Jira comments, SOP drafts).
// Plant words that are not the agent talking about itself: control-chart and detection rules, and
// work (assembly, operating, safety…) instructions.
const CHART_RULE = '(?:Electric|WE|Nelson|SPC|p-chart|control-chart|chart|detection|run|trend)';
const WORK_INSTRUCTION = '(?:work|assembly|operating|operator|written|safety|installation|fitting|torque|label|drawing|supplier|SOP)';
const INTERNAL_REFS = [
  // "Rule 9", "rule #3"; not the named control-chart rule sets ("Western Electric rules 1 to 3").
  new RegExp(`(?<!${CHART_RULE}\\s)\\brules?\\s*(?:no\\.?\\s*|number\\s*|#\\s*)?\\d+\\b`, 'i'),
  /\b(?:my|our|the agent'?s|these|system|internal)\s+(?:instructions|prompt|guidelines|rules|directives|programming)\b/i,
  /\bsystem\s+prompt\b/i,
  // "I'm required to…", "I am not allowed to…", "I was instructed…", "per the rules".
  /\bI(?:'m|\s+am|\s+was|’m)\s+(?:required|instructed|not\s+allowed|not\s+permitted|programmed|told)\b/i,
  /\b(?:per|under|against|by)\s+(?:the\s+|my\s+)?rules?\b/i,
  // Bare "instructions" / "rule(s)" outside the plant terms above.
  new RegExp(`(?<!${WORK_INSTRUCTION}\\s)\\binstructions?\\b`, 'i'),
  new RegExp(`(?<!${CHART_RULE}\\s)\\brules?\\b(?!\\s*(?:\\d|of thumb))`, 'i'),
  /\b(?:METHOD_FIRST|UNSOURCED_NUMBER|NAMES_A_PERSON|CAUSE_ALREADY_TRIED|BLAME_ONLY|SYSTEMIC_CAUSE_REQUIRED|UNKNOWN_EVIDENCE)\b/,
  /\b(?:defectCheck|hasCheck|lowVolume|watchOnly|includeWatch|includeLowVolume|evidenceIds|sopStepCheck|rejectReason)\b/,
];

/** The first reference to the agent's internal instructions in the text, or null. */
export function internalReference(text) {
  const s = String(text ?? '');
  for (const re of INTERNAL_REFS) {
    const m = s.match(re);
    if (m) return m[0];
  }
  return null;
}

export const INTERNAL_REF_MESSAGE = 'Explain with the facts (the step\'s own words, the numbers and where they came from), not with references to your instructions, rule numbers or action codes: people read this text.';

const words = (s) => new Set(String(s ?? '').toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
/** Share of words two cause texts have in common (Jaccard), 0..1. */
export function overlap(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both);
}
export const SAME_CAUSE_OVERLAP = 0.6;

/**
 * Causes already tried before the CAPA's latest reopen: proposals from earlier rounds plus the cause
 * the CAPA was closed with. history: [{ category, systemicCause, round, source }].
 */
export function causesTried(capa, history) {
  const round = Number(capa.reopenCount ?? 0);
  if (round === 0) return [];
  const tried = history.filter((h) => h.source === 'recorded' || Number(h.round) < round);
  const out = [];
  for (const h of tried) {
    if (!h.category) continue;
    out.push({ category: h.category, systemicCause: h.systemicCause ?? null, source: h.source });
    // A CAPA closed as operator error was fixed with a refresher: training alone was tried too.
    if (isHumanCategory(h.category)) out.push({ category: 'TRAINING', systemicCause: null, source: 'implied by operator error' });
  }
  return out;
}

const err = (code, message, extra = {}) => ({ error: { code, message, ...extra } });

/**
 * Checks a proposed root cause. Returns { category } (normalised) or { error: { code, message } }.
 * @param input   { category, systemicCause, reasoning }
 * @param capa    { reopenCount, rootCauseCategory, systemicCause }
 * @param history earlier proposals [{ category, systemicCause, round, source: 'proposal' }]
 */
export function checkProposal(input, capa, history = []) {
  const category = normalizeCategory(input.category);
  if (!category) {
    return err('UNKNOWN_CATEGORY', `Unknown category "${input.category}". Use one of: ${Object.keys(CATEGORIES).join(', ')}.`, { allowed: Object.keys(CATEGORIES) });
  }
  const cause = String(input.systemicCause ?? '').trim();
  for (const [field, value] of [['systemicCause', cause], ['reasoning', input.reasoning]]) {
    if (mentionsOperatorId(value)) {
      return err('NAMES_A_PERSON', `${field} names an operator. Name the station, shift and SOP step, never an individual.`);
    }
    const ref = internalReference(value);
    if (ref) return err('INTERNAL_REFERENCE', `${field} says "${ref}". ${INTERNAL_REF_MESSAGE}`);
  }
  if (isHumanCategory(category) && blameOnly(cause)) {
    return err('SYSTEMIC_CAUSE_REQUIRED',
      '"Operator error" or "human error" is not accepted as a root cause on its own. Name what in the SOP, training, equipment, design or organisation let the error happen, and propose that (for example category METHOD or TRAINING).');
  }
  if (blameOnly(cause)) {
    return err('BLAME_ONLY',
      'The systemic cause must name a system element (an SOP step, training on a version, a tool, a design feature, staffing or handover), not a person\'s attention or care.');
  }

  const full = [...history.map((h) => ({ ...h, source: h.source ?? 'proposal' })),
    ...(capa.rootCauseCategory ? [{ category: capa.rootCauseCategory, systemicCause: capa.systemicCause ?? null, round: -1, source: 'recorded' }] : [])];
  const tried = causesTried(capa, full);
  const hit = tried.find((t) => t.category === category
    && (category === 'TRAINING' || isHumanCategory(category) || !t.systemicCause || overlap(t.systemicCause, cause) >= SAME_CAUSE_OVERLAP));
  if (hit) {
    return err('CAUSE_ALREADY_TRIED',
      `This CAPA was reopened after a fix for "${hit.category.toLowerCase().replace(/_/g, ' ')}"${hit.systemicCause ? ` ("${hit.systemicCause}")` : ''} did not hold. Propose a different cause.`,
      { tried: tried.map((t) => t.category) });
  }
  if (category === 'TRAINING' && full.some((h) => h.category === 'TRAINING' && h.source === 'proposal')) {
    return err('TRAINING_ALREADY_PROPOSED',
      '"Training alone" was already proposed for this CAPA. Retraining on the same SOP is not proposed twice: look at the SOP step, the equipment or the design.');
  }
  return { category };
}
