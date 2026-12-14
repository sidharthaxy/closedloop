// Reads an SOP page (Confluence storage format, as written from "SOP template"): the details table
// (SOP code, line and station, operation, owner, version) and the step table (Step, Instruction,
// Key point, Reason). Pure: no Forge imports.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—' };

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
 * { details: { sopCode, station, operation, owner, version }, steps: [{ stepNo, instruction, keyPoint, reason }] }.
 * steps is empty if no table has the Step / Instruction header.
 */
export function readSop(storage) {
  const all = tables(storage);
  const details = {};
  const steps = [];
  for (const rows of all) {
    const head = (rows[0] ?? []).map(norm);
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
  return { details, steps };
}

/** "L2_S35" -> "SOP-L2-S35" (the naming the SOP template asks for). */
export const sopCodeForStation = (stationCode) => `SOP-${String(stationCode).replace(/_/g, '-')}`;
