// SQL used only by the dev-only M7 fixture loader: an approved SOP change with its publish date.
// (M6 writes sop_changes through the real approval flow.)

import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';

export async function insertApprovedSopChange(c) {
  await sql.prepare(
    `INSERT INTO sop_changes (id, capa_key, page_id, base_version, step_no, before_text, after_text, reason, evidence_json,
                              status, decided_by, decided_at, reject_reason, demo, sop_code, new_version, published_on, batch_id)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, 'APPROVED', NULL, ?, NULL, FALSE, ?, ?, ?, ?)`,
  ).bindParams(c.id, c.capaKey, c.pageId, c.baseVersion, c.stepNo, c.afterText, c.reason, nowUtc(), c.sopCode, c.newVersion, c.publishedOn, c.batchId).execute();
}
