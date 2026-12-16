// Per-user preferences (user_prefs). The account id always comes from the resolver's invocation
// context, never from the page. Remove demo data and Undo never touch this table.

import { sql } from '@forge/sql';
import { nowUtc } from './importQueries.js';
import { TOUR } from '../engine/tour.js';

const run = (query, params = []) => sql.prepare(query).bindParams(...params).execute();

/**
 * The user's tour status. The first read writes a NEW row: firstVisit is true only for the read
 * that created it, so the popover opens by itself once, even with two tabs open.
 */
export async function readTourStatus(accountId) {
  const ins = await run('INSERT IGNORE INTO user_prefs (account_id, tour_status, updated_at) VALUES (?, ?, ?)', [accountId, TOUR.NEW, nowUtc()]);
  const firstVisit = Number(ins?.rows?.affectedRows ?? 0) === 1;
  const r = await run('SELECT tour_status FROM user_prefs WHERE account_id = ?', [accountId]);
  return { stored: r.rows[0]?.tour_status ?? null, firstVisit };
}

export async function writeTourStatus(accountId, status) {
  await run(
    'INSERT INTO user_prefs (account_id, tour_status, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE tour_status = VALUES(tour_status), updated_at = VALUES(updated_at)',
    [accountId, status, nowUtc()],
  );
}
