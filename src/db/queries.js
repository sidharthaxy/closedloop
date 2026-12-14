// SQL access for ClosedLoop. Every query here is parameterised (sql.prepare + bindParams)
// unless it takes no input at all.

import { sql } from '@forge/sql';

/** Tables that exist in this installation's database (proof that migrations ran). */
export async function listTables() {
  const result = await sql.executeRaw('SHOW TABLES');
  // SHOW TABLES returns one column whose name depends on the database name, e.g.
  // { "Tables_in_xyz": "capas" }; take the first value of each row.
  return result.rows.map((row) => Object.values(row)[0]).sort();
}

export async function getSetting(key) {
  const result = await sql.prepare('SELECT v FROM settings WHERE k = ?').bindParams(key).execute();
  return result.rows.length ? result.rows[0].v : null;
}

export async function setSetting(key, value) {
  await sql
    .prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)')
    .bindParams(key, value)
    .execute();
}

/** Inserts a setting only if it is not set yet, so user changes survive re-running setup. */
export async function insertSettingIfMissing(key, value) {
  await sql
    .prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE k = k')
    .bindParams(key, value)
    .execute();
}

export async function deleteSetting(key) {
  await sql.prepare('DELETE FROM settings WHERE k = ?').bindParams(key).execute();
}
