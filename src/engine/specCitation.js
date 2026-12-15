// When an SOP step quotes a value from the page's part specification table, it must name that row's
// source in full, as written (document, revision and note: "Drawing DRW-L2-4471 rev C, note 6"), so
// an operator or auditor can find the value. Pure.

// Letters and digits only, so spacing and punctuation never decide ("25 ± 2 N·m" = "25±2 N.m";
// "DRW-L2-4471 rev C, note 6" = "DRW L2 4471, rev. C note 6"). Entities are decoded by the reader.
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The source as it may appear in the step: whole, or without a leading "Drawing"/"Dwg". */
function sourceForms(source) {
  const s = String(source ?? '').toLowerCase().trim();
  return [s, s.replace(/^(?:drawing|dwg\.?)\s+/, '')].map(norm).filter(Boolean);
}

/**
 * Spec rows whose value the text quotes but whose full source it does not name.
 * specs: [{ row, characteristic, specification, source }] (readSop). Returns [{ row, specification, source }].
 */
export function missingSpecSources(text, specs) {
  const t = norm(text);
  const out = [];
  for (const s of specs ?? []) {
    const value = norm(s.specification);
    if (!value || !s.source || !t.includes(value)) continue;
    if (!sourceForms(s.source).some((f) => t.includes(f))) out.push({ row: s.row, specification: s.specification, source: s.source });
  }
  return out;
}
