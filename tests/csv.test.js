import { describe, expect, it } from 'vitest';
import { byteLength, chunkLines, isBlank, parseLine, splitLines, stripBom } from '../src/engine/csv.js';

describe('parseLine', () => {
  it('splits plain fields and keeps empty ones', () => {
    expect(parseLine('a,b,,d')).toEqual({ fields: ['a', 'b', '', 'd'] });
    expect(parseLine('a,b,')).toEqual({ fields: ['a', 'b', ''] });
    expect(parseLine('')).toEqual({ fields: [''] });
  });

  it('reads quoted fields with commas and doubled quotes', () => {
    expect(parseLine('"L2_S32","a,b","say ""hi"""')).toEqual({ fields: ['L2_S32', 'a,b', 'say "hi"'] });
    expect(parseLine('"x" ,y')).toEqual({ fields: ['x', 'y'] });
    expect(parseLine('""')).toEqual({ fields: [''] });
  });

  it('rejects broken quoting', () => {
    expect(parseLine('"open,b').error).toMatch(/not closed/);
    expect(parseLine('"a"b,c').error).toMatch(/after a closing quote/);
    expect(parseLine('ab"c,d').error).toMatch(/quote inside an unquoted field/);
  });
});

describe('lines', () => {
  it('splits on any line ending and drops one final empty line', () => {
    expect(splitLines('a\r\nb\nc\rd\n')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitLines('a\n\nb')).toEqual(['a', '', 'b']);
  });

  it('strips a byte-order mark', () => {
    expect(stripBom('﻿station_code')).toBe('station_code');
    expect(stripBom('station_code')).toBe('station_code');
  });

  it('treats lines of spaces or commas as blank', () => {
    expect(isBlank('')).toBe(true);
    expect(isBlank(' , ,,')).toBe(true);
    expect(isBlank('a,,')).toBe(false);
  });
});

describe('chunkLines', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `L5_S${i % 25},2026-03-02,A,${1000 + i},${i % 9}`);

  it('keeps every line once, in order, with the right first line numbers', () => {
    const chunks = chunkLines(lines, 2, 4000);
    expect(chunks.length).toBeGreaterThan(5);
    const back = chunks.flatMap((c) => c.text.split('\n'));
    expect(back).toEqual(lines);
    let expected = 2;
    for (const c of chunks) {
      expect(c.firstLine).toBe(expected);
      expected += c.text.split('\n').length;
    }
  });

  it('keeps every chunk within the byte limit once JSON-encoded', () => {
    for (const c of chunkLines(lines, 2, 4000)) {
      expect(byteLength(JSON.stringify(c.text))).toBeLessThanOrEqual(4000);
    }
    // Quotes and non-ASCII text grow when encoded; the limit still holds.
    const odd = Array.from({ length: 300 }, (_, i) => `"q""uote ${i}",é€,"x"`);
    for (const c of chunkLines(odd, 2, 1000)) {
      expect(byteLength(JSON.stringify(c.text))).toBeLessThanOrEqual(1000);
    }
  });

  it('refuses a single line longer than a chunk', () => {
    expect(() => chunkLines(['x'.repeat(500)], 7, 100)).toThrow(/Line 7 is too long/);
  });

  it('returns nothing for no lines', () => {
    expect(chunkLines([], 2, 1000)).toEqual([]);
  });
});
