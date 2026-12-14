// Numbers with a unit in an SOP step ("25 Nm", "± 2 Nm", "3 mm", "40 °C", "5 s", "95 %"), and the
// check that a drafted step states only values that already appear in its sources: the current SOP
// page and the evidence the agent cites. The agent must not invent a spec value; when the value is
// not in ClosedLoop's data it refers to the drawing or the spec instead. Pure, no Forge imports.

const UNITS = [
  // [canonical, ...spellings]; longest spellings first within the alternation below.
  ['Nm', 'N·m', 'N.m', 'N m', 'Nm', 'newton metres', 'newton meters', 'newton-metres', 'newton-meters'],
  ['kN', 'kN'],
  ['N', 'N', 'newtons'],
  ['mm', 'mm', 'millimetres', 'millimeters'],
  ['cm', 'cm', 'centimetres', 'centimeters'],
  ['µm', 'µm', 'um', 'microns'],
  ['°C', '°C', '° C', 'degC', 'degrees C', 'degrees Celsius'],
  ['°F', '°F', '° F', 'degrees F', 'degrees Fahrenheit'],
  ['°', '°', 'deg', 'degrees'],
  ['%', '%', 'percent', 'per cent'],
  ['s', 's', 'sec', 'secs', 'second', 'seconds'],
  ['ms', 'ms'],
  ['min', 'min', 'mins', 'minute', 'minutes'],
  ['h', 'h', 'hr', 'hrs', 'hour', 'hours'],
  ['bar', 'bar'],
  ['psi', 'psi'],
  ['kPa', 'kPa'],
  ['MPa', 'MPa'],
  ['Pa', 'Pa'],
  ['rpm', 'rpm', 'RPM'],
  ['kg', 'kg'],
  ['g', 'g', 'grams'],
  ['ml', 'ml', 'mL'],
  ['l', 'L', 'litres', 'liters'],
  ['V', 'V', 'volts'],
  ['A', 'A', 'amps'],
  ['kV', 'kV'],
  ['mA', 'mA'],
  ['Hz', 'Hz'],
  ['lux', 'lux', 'lx'],
];

const CANON = new Map();
for (const [canon, ...spellings] of UNITS) for (const s of spellings) CANON.set(s.toLowerCase(), canon);
const EXACT = new Map();
for (const [canon, ...spellings] of UNITS) for (const s of spellings) EXACT.set(s, canon);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SPELLINGS = [...new Set(UNITS.flatMap(([, ...s]) => s))].sort((a, b) => b.length - a.length);
const NUM = '(\\d+(?:[.,]\\d+)?)';
const SEP = '\\s*(?:±|\\+/-|\\+-|–|—|-|to)\\s*';
// A number, optionally "± n" or "– n" (a tolerance or a range), then a unit not followed by a letter.
const RE = new RegExp(`(?<![\\w.])${NUM}(?:${SEP}${NUM})?\\s?(${SPELLINGS.map(esc).join('|')})(?![\\p{L}\\d])`, 'giu');

const value = (s) => Number(String(s).replace(',', '.'));

/** The unit as written: exact spelling first; other cases only for units longer than one letter. */
function unitOf(raw) {
  if (EXACT.has(raw)) return EXACT.get(raw);
  return raw.length > 1 ? CANON.get(raw.toLowerCase()) ?? null : null; // "5 a", "step 4 n": not units
}

/** Every number-with-unit in the text: [{ raw, value, unit }]. "25 ± 2 Nm" gives 25 Nm and 2 Nm. */
export function quantities(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(RE)) {
    const [raw, a, b, unitRaw] = m;
    const unit = unitOf(unitRaw);
    if (!unit) continue;
    out.push({ raw: raw.trim(), value: value(a), unit });
    if (b !== undefined) out.push({ raw: raw.trim(), value: value(b), unit });
  }
  return out;
}

const same = (x, y) => x.unit === y.unit && Math.abs(x.value - y.value) < 1e-9;

/**
 * The quantities in `text` that appear in none of the sources (strings: the SOP page text, figures
 * from the cited evidence). Returns their raw spellings, without repeats.
 */
export function unsourcedQuantities(text, sources) {
  const known = (sources ?? []).flatMap((s) => quantities(s));
  const missing = quantities(text).filter((q) => !known.some((k) => same(q, k)));
  return [...new Set(missing.map((q) => q.raw))];
}
