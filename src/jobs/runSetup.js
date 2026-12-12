// Queue job: create or upgrade the Forge SQL schema, then write default settings.
// Runs in the async event consumer (timeout 900 s), never in a UI resolver.

import { runMigrations, DEFAULT_SETTINGS, EXPECTED_TABLES } from '../db/migrations.js';
import { insertSettingIfMissing, listTables, setSetting } from '../db/queries.js';

export async function runSetupJob({ jobId }) {
  const applied = await runMigrations();
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await insertSettingIfMissing(key, value);
  }
  const tables = await listTables();
  const missing = EXPECTED_TABLES.filter((t) => !tables.includes(t));
  const status = {
    jobId,
    finishedAt: new Date().toISOString(),
    applied,
    tables,
    missing,
    ok: missing.length === 0,
  };
  await setSetting('setup.lastRun', JSON.stringify(status));
  // Visible with `forge logs`: proof of the schema on this installation.
  console.log(`[setup] job ${jobId} applied=${JSON.stringify(applied)} tables=${JSON.stringify(tables)} missing=${JSON.stringify(missing)}`);
  return status;
}
