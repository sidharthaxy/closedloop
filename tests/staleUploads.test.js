// Uploads abandoned mid-way (browser closed): the daily job deletes imports still RECEIVING after
// 24 hours, and their staged chunks, by the real clock (not the time slider's date).
import { describe, expect, it, vi } from 'vitest';

const calls = [];
const imports = new Map();
const chunks = [];

vi.mock('@forge/sql', () => ({
  sql: {
    prepare: (query) => ({
      bindParams: (...params) => ({
        execute: async () => {
          calls.push({ query, params });
          if (/^SELECT id FROM imports WHERE status = 'RECEIVING' AND updated_at < \?/.test(query)) {
            return { rows: [...imports.values()].filter((i) => i.status === 'RECEIVING' && i.updated_at < params[0]).map((i) => ({ id: i.id })) };
          }
          if (/^DELETE FROM import_chunks WHERE import_id IN/.test(query)) {
            for (let k = chunks.length - 1; k >= 0; k -= 1) if (params.includes(chunks[k].importId)) chunks.splice(k, 1);
            return { rows: { affectedRows: 0 } };
          }
          if (/^DELETE FROM imports WHERE status = 'RECEIVING' AND id IN/.test(query)) {
            for (const id of params) if (imports.get(id)?.status === 'RECEIVING') imports.delete(id);
            return { rows: { affectedRows: 0 } };
          }
          throw new Error(`unexpected query: ${query}`);
        },
      }),
    }),
  },
}));

const { deleteStaleReceiving } = await import('../src/db/importQueries.js');
const { cleanStaleUploads } = await import('../src/jobs/daily.js');

describe('stale uploads', () => {
  it('deletes RECEIVING imports untouched for 24 hours with their chunks, and nothing else', async () => {
    imports.set('old', { id: 'old', status: 'RECEIVING', updated_at: '2026-12-14 09:00:00' });
    imports.set('fresh', { id: 'fresh', status: 'RECEIVING', updated_at: '2026-12-15 11:00:00' });
    imports.set('done', { id: 'done', status: 'DONE', updated_at: '2026-12-01 09:00:00' });
    chunks.push({ importId: 'old', seq: 0 }, { importId: 'old', seq: 1 }, { importId: 'fresh', seq: 0 });

    const r = await cleanStaleUploads({ now: () => new Date('2026-12-15T12:00:00Z'), deleteStale: deleteStaleReceiving });
    expect(r.before).toBe('2026-12-14 12:00:00');
    expect(r.ids).toEqual(['old']);
    expect([...imports.keys()].sort()).toEqual(['done', 'fresh']);
    expect(chunks.map((c) => c.importId)).toEqual(['fresh']);
  });

  it('does nothing when no upload is stuck', async () => {
    calls.length = 0;
    expect(await deleteStaleReceiving('2026-01-01 00:00:00')).toEqual([]);
    expect(calls.filter((c) => c.query.startsWith('DELETE'))).toEqual([]);
  });
});
