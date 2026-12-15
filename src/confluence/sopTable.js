// Reads an SOP page (Confluence storage format, as written from "SOP template"): the details table
// (SOP code, line and station, operation, owner, version) and the step table (Step, Instruction,
// Key point, Reason). Pure: no Forge imports.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', plusmn: '±', middot: '·', deg: '°', micro: 'µ', times: '×', le: '≤', ge: '≥' };

/** Storage XHTML of one cell -> plain text. */
export function cellText(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>\s*<p[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every table of a storage document as rows of cell texts. */
export function tables(storage) {
  const out = [];
  for (const t of String(storage ?? '').match(/<table[\s\S]*?<\/table>/gi) ?? []) {
    const rows = [];
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
      const cells = [...tr.matchAll(/<(td|th)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => cellText(m[2]));
      if (cells.length) rows.push(cells);
    }
    out.push(rows);
  }
  return out;
}

const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');

/**
 * { details: { sopCode, station, operation, owner, version }, steps: [{ stepNo, instruction, keyPoint, reason }],
 *   specs: [{ row, characteristic, specification, source }] }.
 * steps is empty if no table has the Step / Instruction header. specs come from a part specification
 * table (Characteristic, Specification, Source), such as values taken from the part drawing.
 */
export function readSop(storage) {
  const all = tables(storage);
  const details = {};
  const steps = [];
  const specs = [];
  for (const rows of all) {
    const head = (rows[0] ?? []).map(norm);
    const iChar = head.indexOf('characteristic');
    const iSpec = head.findIndex((h) => h === 'specification' || h === 'value' || h === 'nominal');
    if (iChar >= 0 && iSpec >= 0) {
      const iSource = head.findIndex((h) => h === 'source' || h === 'drawing' || h === 'reference');
      rows.slice(1).forEach((r) => {
        if (!r[iChar] && !r[iSpec]) return;
        specs.push({ row: specs.length + 1, characteristic: r[iChar] ?? '', specification: r[iSpec] ?? '', source: iSource >= 0 ? r[iSource] ?? '' : '' });
      });
      continue;
    }
    const iStep = head.indexOf('step');
    const iInstr = head.indexOf('instruction');
    if (iStep >= 0 && iInstr >= 0) {
      const iKey = head.indexOf('keypoint');
      const iReason = head.indexOf('reason');
      for (const r of rows.slice(1)) {
        const n = Number.parseInt(r[iStep], 10);
        if (!Number.isInteger(n)) continue;
        steps.push({ stepNo: n, instruction: r[iInstr] ?? '', keyPoint: iKey >= 0 ? r[iKey] ?? '' : '', reason: iReason >= 0 ? r[iReason] ?? '' : '' });
      }
      continue;
    }
    for (const r of rows) {
      if (r.length < 2) continue;
      const k = norm(r[0]);
      if (k === 'sopcode') details.sopCode = r[1];
      else if (k === 'lineandstation' || k === 'station') details.station = r[1];
      else if (k === 'operation') details.operation = r[1];
      else if (k === 'owner') details.owner = r[1];
      else if (k === 'version' || k === 'sopversion') {
        const v = Number.parseInt(String(r[1]).replace(/^v/i, ''), 10);
        details.version = Number.isInteger(v) ? v : null;
      }
    }
  }
  return { details, steps, specs };
}

/** "L2_S35" -> "SOP-L2-S35" (the naming the SOP template asks for). */
export const sopCodeForStation = (stationCode) => `SOP-${String(stationCode).replace(/_/g, '-')}`;

// ---------- editing (M6: Approve and publish) ----------

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const CELL = /<(td|th)([^>]*)>([\s\S]*?)<\/\1>/gi;

/** Replaces the content of cell i of a <tr> (keeps the cell's tag and attributes). */
function setCell(tr, i, html) {
  let n = -1;
  return tr.replace(CELL, (m, tag, attrs) => {
    n += 1;
    return n === i ? `<${tag}${attrs}>${html}</${tag}>` : m;
  });
}

/**
 * The SOP page with one step changed: the Instruction cell of the step's row, nothing else on the
 * page. A step one past the last is added as a new row. Returns { storage } or { error }.
 */
export function replaceStep(storage, stepNo, newText) {
  const doc = String(storage ?? '');
  for (const t of doc.match(/<table[\s\S]*?<\/table>/gi) ?? []) {
    const rows = t.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    const head = [...(rows[0] ?? '').matchAll(CELL)].map((m) => norm(cellText(m[3])));
    const iStep = head.indexOf('step');
    const iInstr = head.indexOf('instruction');
    if (iStep < 0 || iInstr < 0) continue;
    const cellsOf = (tr) => [...tr.matchAll(CELL)].map((m) => cellText(m[3]));
    const hit = rows.slice(1).find((tr) => Number.parseInt(cellsOf(tr)[iStep], 10) === stepNo);
    if (hit) {
      const table = t.replace(hit, () => setCell(hit, iInstr, `<p>${escHtml(newText)}</p>`));
      return { storage: doc.replace(t, () => table), added: false };
    }
    const numbers = rows.slice(1).map((tr) => Number.parseInt(cellsOf(tr)[iStep], 10)).filter(Number.isInteger);
    const last = numbers.length ? Math.max(...numbers) : 0;
    if (stepNo !== last + 1) return { error: `The SOP has steps 1 to ${last}; step ${stepNo} is not one of them.` };
    const cells = head.map((_, i) => `<td><p>${i === iStep ? stepNo : i === iInstr ? escHtml(newText) : ''}</p></td>`).join('');
    const table = t.replace(/(<\/tbody>)?\s*<\/table>$/i, (m, tbody) => `<tr>${cells}</tr>${tbody ?? ''}</table>`);
    return { storage: doc.replace(t, () => table), added: true };
  }
  return { error: 'The SOP page has no step table with Step and Instruction columns.' };
}

/** Sets the details table's Version row to n (the SOP version, not Confluence's page version). */
export function setSopVersion(storage, n) {
  const doc = String(storage ?? '');
  for (const t of doc.match(/<table[\s\S]*?<\/table>/gi) ?? []) {
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
      const cells = [...tr.matchAll(CELL)];
      if (cells.length < 2) continue;
      const k = norm(cellText(cells[0][3]));
      if (k === 'version' || k === 'sopversion') {
        return { storage: doc.replace(t, () => t.replace(tr, () => setCell(tr, 1, `<p>${n}</p>`))), found: true };
      }
    }
  }
  return { storage: doc, found: false };
}
