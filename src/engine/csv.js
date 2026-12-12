// CSV reading for ClosedLoop imports. Pure functions, no Forge imports; shared with the Data tab
// (the browser uses chunkLines to cut a file into queue-sized pieces).
//
// The format is line based: one record per line. A quoted field may hold commas and doubled quotes
// ("") but not a line break; no import column needs one, and keeping records on one line lets a file
// be cut into chunks at any line boundary and still report the file's own line numbers.

const encoder = new TextEncoder();

/** UTF-8 byte length of a string. */
export function byteLength(s) {
  return encoder.encode(s).length;
}

/** Removes a leading UTF-8 byte-order mark (Excel adds one to "CSV UTF-8" files). */
export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Splits text into lines on \r\n, \n or \r. A final line break does not add an empty line. */
export function splitLines(text) {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function isBlank(line) {
  return line.trim() === '' || /^[\s,]*$/.test(line);
}

/**
 * Parses one CSV record. Returns { fields } or { error }.
 * Unquoted fields are kept as written (callers trim); quoted fields keep inner spaces.
 */
export function parseLine(line) {
  const fields = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    if (line[i] === '"') {
      let value = '';
      i += 1;
      for (;;) {
        if (i >= n) return { error: 'a quoted field is not closed (quoted fields cannot span lines)' };
        const c = line[i];
        if (c === '"') {
          if (line[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i += 1;
            break;
          }
        } else {
          value += c;
          i += 1;
        }
      }
      // Allow spaces after the closing quote, then a comma or the end of the line.
      while (i < n && (line[i] === ' ' || line[i] === '\t')) i += 1;
      fields.push(value);
      if (i >= n) return { fields };
      if (line[i] !== ',') return { error: 'unexpected text after a closing quote' };
      i += 1;
    } else {
      const comma = line.indexOf(',', i);
      const end = comma === -1 ? n : comma;
      const value = line.slice(i, end);
      if (value.includes('"')) return { error: 'a quote inside an unquoted field (wrap the field in quotes and double the quote)' };
      fields.push(value);
      if (comma === -1) return { fields };
      i = comma + 1;
    }
  }
}

/**
 * Cuts data lines into chunks for the job queue. Each chunk's text, once JSON-encoded, takes at
 * most maxBytes (a queue event for a long-running consumer may be at most 100 KB in all).
 * firstLine is the file line number of lines[0]; each chunk records the number of its own first line
 * so errors point at the line the user sees in their editor.
 */
export function chunkLines(lines, firstLine, maxBytes) {
  const chunks = [];
  let current = [];
  let size = 2; // the two quotes around a JSON string
  let start = firstLine;
  lines.forEach((line, idx) => {
    // JSON-encoded size of the line plus the "\n" that joins it (2 bytes once escaped).
    const cost = byteLength(JSON.stringify(line)) - 2 + 2;
    if (cost + 2 > maxBytes) {
      throw new Error(`Line ${firstLine + idx} is too long (${cost} bytes); is this the right file?`);
    }
    if (current.length && size + cost > maxBytes) {
      chunks.push({ firstLine: start, text: current.join('\n') });
      current = [];
      size = 2;
      start = firstLine + idx;
    }
    current.push(line);
    size += cost;
  });
  if (current.length) chunks.push({ firstLine: start, text: current.join('\n') });
  return chunks;
}
