// Forge SQL schema for ClosedLoop (guide part 6.4).
//
// Rules from the guide and the Forge SQL docs:
// - ids are VARCHAR(64) UUID strings; no AUTO_INCREMENT; no foreign keys (Forge SQL has none).
// - one statement per migration (Forge SQL runs a single query per statement).
// - migrations are tracked by name by @forge/sql's migrationRunner, so each name is applied once
//   per installation. Never rename or edit a shipped migration: add a new one instead.
//
// Additions to part 6.4, all additive:
// - every table that "Load demo factory" can write to has demo BOOLEAN, so "Remove demo data"
//   can delete exactly what it created (CLAUDE.md hard rule). 6.4 lists demo only on
//   production_weekly and capas.
// - tables that 6.4 lists without a key get a primary key (roster, training, ml_* tables).
// - signals gets defect_code, so detection can attach a signal to an open CAPA on the same
//   line/station/defect code (guide part 5).
// - secondary indexes for the lookups the actions and the daily check make, so each SELECT
//   stays well under the 5 s limit.

import { migrationRunner } from '@forge/sql';

export const MIGRATIONS = [
  [
    'v001_create_lines',
    `CREATE TABLE IF NOT EXISTS \`lines\` (
      id VARCHAR(64) NOT NULL,
      name VARCHAR(255) NOT NULL,
      plant VARCHAR(255) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (id)
    )`,
  ],
  [
    'v002_create_stations',
    `CREATE TABLE IF NOT EXISTS stations (
      id VARCHAR(64) NOT NULL,
      line_id VARCHAR(64) NOT NULL,
      code VARCHAR(64) NOT NULL,
      name VARCHAR(255) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (id),
      UNIQUE KEY uq_stations_code (code),
      KEY idx_stations_line (line_id)
    )`,
  ],
  [
    'v003_create_production_weekly',
    `CREATE TABLE IF NOT EXISTS production_weekly (
      station_id VARCHAR(64) NOT NULL,
      week_start DATE NOT NULL,
      shift VARCHAR(16) NOT NULL,
      parts INT NOT NULL,
      defects INT NOT NULL,
      source VARCHAR(32) NOT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (station_id, week_start, shift, source)
    )`,
  ],
  [
    'v004_create_signals',
    `CREATE TABLE IF NOT EXISTS signals (
      id VARCHAR(64) NOT NULL,
      station_id VARCHAR(64) NOT NULL,
      defect_code VARCHAR(64) NULL,
      week_start DATE NOT NULL,
      rule VARCHAR(32) NOT NULL,
      rate DOUBLE NOT NULL,
      baseline_rate DOUBLE NOT NULL,
      status VARCHAR(16) NOT NULL,
      capa_key VARCHAR(64) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_signals_station_week (station_id, week_start),
      KEY idx_signals_status (status)
    )`,
  ],
  [
    'v005_create_capas',
    `CREATE TABLE IF NOT EXISTS capas (
      issue_key VARCHAR(64) NOT NULL,
      station_id VARCHAR(64) NOT NULL,
      defect_code VARCHAR(64) NULL,
      stage VARCHAR(32) NOT NULL,
      baseline_start DATE NULL,
      baseline_end DATE NULL,
      n0 INT NULL,
      x0 INT NULL,
      spike_start DATE NULL,
      spike_end DATE NULL,
      ps DOUBLE NULL,
      effective_date DATE NULL,
      sop_page_id VARCHAR(64) NULL,
      sop_version_at_e INT NULL,
      reopen_count INT NOT NULL DEFAULT 0,
      root_cause_category VARCHAR(64) NULL,
      systemic_cause TEXT NULL,
      escalated BOOLEAN NOT NULL DEFAULT FALSE,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (issue_key),
      KEY idx_capas_station (station_id, defect_code),
      KEY idx_capas_stage (stage)
    )`,
  ],
  [
    'v006_create_sop_changes',
    `CREATE TABLE IF NOT EXISTS sop_changes (
      id VARCHAR(64) NOT NULL,
      capa_key VARCHAR(64) NOT NULL,
      page_id VARCHAR(64) NOT NULL,
      base_version INT NOT NULL,
      step_no INT NOT NULL,
      before_text TEXT NULL,
      after_text TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_json TEXT NULL,
      status VARCHAR(16) NOT NULL,
      decided_by VARCHAR(128) NULL,
      decided_at DATETIME NULL,
      reject_reason TEXT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (id),
      KEY idx_sop_changes_capa (capa_key)
    )`,
  ],
  [
    'v007_create_roster',
    `CREATE TABLE IF NOT EXISTS roster (
      operator_id VARCHAR(64) NOT NULL,
      station_id VARCHAR(64) NOT NULL,
      shift VARCHAR(16) NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (operator_id, station_id, shift),
      KEY idx_roster_station_shift (station_id, shift)
    )`,
  ],
  [
    'v008_create_training',
    `CREATE TABLE IF NOT EXISTS training (
      capa_key VARCHAR(64) NOT NULL,
      operator_id VARCHAR(64) NOT NULL,
      shift VARCHAR(16) NOT NULL,
      task_key VARCHAR(64) NULL,
      status VARCHAR(16) NOT NULL,
      completed_at DATETIME NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (capa_key, operator_id)
    )`,
  ],
  [
    'v009_create_verdicts',
    `CREATE TABLE IF NOT EXISTS verdicts (
      id VARCHAR(64) NOT NULL,
      capa_key VARCHAR(64) NOT NULL,
      checkpoint_day INT NOT NULL,
      as_of DATE NOT NULL,
      n1 INT NOT NULL,
      x1 INT NOT NULL,
      p1 DOUBLE NULL,
      upper95 DOUBLE NULL,
      p_value DOUBLE NULL,
      verdict VARCHAR(32) NOT NULL,
      note TEXT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_verdicts_capa (capa_key, as_of)
    )`,
  ],
  [
    'v010_create_field_complaints',
    `CREATE TABLE IF NOT EXISTS field_complaints (
      id VARCHAR(64) NOT NULL,
      source VARCHAR(32) NOT NULL,
      serial_or_vin VARCHAR(64) NOT NULL,
      production_week DATE NULL,
      component VARCHAR(255) NULL,
      received_at DATETIME NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (id),
      UNIQUE KEY uq_field_complaints_serial (source, serial_or_vin)
    )`,
  ],
  [
    'v011_create_ml_station_scores',
    `CREATE TABLE IF NOT EXISTS ml_station_scores (
      station_id VARCHAR(64) NOT NULL,
      shap_share DOUBLE NOT NULL,
      model_mcc DOUBLE NULL,
      rows_scored INT NULL,
      trained_from DATE NULL,
      trained_to DATE NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (station_id)
    )`,
  ],
  [
    'v012_create_ml_part_scores',
    `CREATE TABLE IF NOT EXISTS ml_part_scores (
      part_id VARCHAR(64) NOT NULL,
      station_id VARCHAR(64) NOT NULL,
      week_start DATE NULL,
      risk DOUBLE NOT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (part_id),
      KEY idx_ml_part_station (station_id, risk)
    )`,
  ],
  [
    'v013_create_settings',
    `CREATE TABLE IF NOT EXISTS settings (
      k VARCHAR(64) NOT NULL,
      v TEXT NULL,
      PRIMARY KEY (k)
    )`,
  ],
  // ---- M2: CSV import (Sidhartha's decisions of 12 Dec 2026, see PROGRESS.md) ----
  [
    // Defects per station, week, shift and defect code. Breaks down production_weekly.defects;
    // defects not broken down count as QC_FAIL (src/engine/importFormats.js).
    'v014_create_defects_weekly',
    `CREATE TABLE IF NOT EXISTS defects_weekly (
      station_id VARCHAR(64) NOT NULL,
      week_start DATE NOT NULL,
      shift VARCHAR(16) NOT NULL,
      defect_code VARCHAR(64) NOT NULL,
      defects INT NOT NULL,
      source VARCHAR(32) NOT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (station_id, week_start, shift, defect_code, source),
      KEY idx_defects_weekly_code (station_id, defect_code, week_start)
    )`,
  ],
  [
    // Who is trained on which SOP version (training.csv). The per-CAPA training table (v008) holds
    // the training tasks ClosedLoop creates in M6.
    'v015_create_sop_training',
    `CREATE TABLE IF NOT EXISTS sop_training (
      operator_id VARCHAR(64) NOT NULL,
      sop_code VARCHAR(64) NOT NULL,
      sop_version INT NOT NULL,
      completed_on DATE NOT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (operator_id, sop_code, sop_version),
      KEY idx_sop_training_sop (sop_code, sop_version)
    )`,
  ],
  [
    // One row per CSV import: status and progress for the Data tab, and the error list.
    'v016_create_imports',
    `CREATE TABLE IF NOT EXISTS imports (
      id VARCHAR(64) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      file_name VARCHAR(255) NULL,
      header TEXT NULL,
      status VARCHAR(16) NOT NULL,
      total_chunks INT NOT NULL,
      chunks_received INT NOT NULL DEFAULT 0,
      rows_total INT NOT NULL DEFAULT 0,
      rows_to_write INT NOT NULL DEFAULT 0,
      rows_written INT NOT NULL DEFAULT 0,
      rows_new INT NOT NULL DEFAULT 0,
      rows_changed INT NOT NULL DEFAULT 0,
      rows_unchanged INT NOT NULL DEFAULT 0,
      rows_removed INT NOT NULL DEFAULT 0,
      stations_created INT NOT NULL DEFAULT 0,
      error_count INT NOT NULL DEFAULT 0,
      errors_json MEDIUMTEXT NULL,
      message TEXT NULL,
      created_by VARCHAR(128) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_imports_created (created_at)
    )`,
  ],
  [
    // Raw CSV chunks staged by the queue consumer until the whole file has arrived; deleted after.
    'v017_create_import_chunks',
    `CREATE TABLE IF NOT EXISTS import_chunks (
      import_id VARCHAR(64) NOT NULL,
      seq INT NOT NULL,
      first_line INT NOT NULL,
      body MEDIUMTEXT NOT NULL,
      PRIMARY KEY (import_id, seq)
    )`,
  ],
  [
    // Line code (L2) so line data can find or create the line a station belongs to.
    'v018_lines_add_code',
    'ALTER TABLE `lines` ADD COLUMN code VARCHAR(64) NULL',
  ],
  ['v019_lines_code_unique', 'CREATE UNIQUE INDEX uq_lines_code ON `lines` (code)'],
  // ---- M4: detection opens CAPAs ----
  // A signal is one week of one series: a station and shift, on its total rate or on one defect
  // code. defect_code is the code that drove it (the CAPA key); series_code is '*' for the total.
  ['v020_signals_add_shift', 'ALTER TABLE signals ADD COLUMN shift VARCHAR(16) NULL'],
  ['v021_signals_add_series_code', 'ALTER TABLE signals ADD COLUMN series_code VARCHAR(64) NULL'],
  ['v022_signals_add_parts', 'ALTER TABLE signals ADD COLUMN parts INT NULL'],
  ['v023_signals_add_defects', 'ALTER TABLE signals ADD COLUMN defects INT NULL'],
  // Expected defects, every rule that fired, the 3σ limit, the baseline window and the spike start.
  ['v024_signals_add_details', 'ALTER TABLE signals ADD COLUMN details_json TEXT NULL'],
  // The shift the CAPA's spike was found in, and the spike window's parts and defects (ps = x / n).
  ['v025_capas_add_shift', 'ALTER TABLE capas ADD COLUMN shift VARCHAR(16) NULL'],
  ['v026_capas_add_spike_n', 'ALTER TABLE capas ADD COLUMN spike_n INT NULL'],
  ['v027_capas_add_spike_x', 'ALTER TABLE capas ADD COLUMN spike_x INT NULL'],
  // The last week detection evaluated for a station: each week is evaluated once.
  ['v028_stations_add_scanned_through', 'ALTER TABLE stations ADD COLUMN scanned_through DATE NULL'],
  // Line data imported together with its defects file runs detection after the defects file only.
  ['v029_imports_add_run_detection', 'ALTER TABLE imports ADD COLUMN run_detection BOOLEAN NOT NULL DEFAULT TRUE'],
  // ---- Import batches and "Undo import" ----
  // batch_id = the import that last wrote the row. Line data and its defects file share one batch
  // (the line import's id). Rows from before batches existed are claimed by the next import that
  // contains them unchanged.
  ['v030_production_add_batch', 'ALTER TABLE production_weekly ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v031_defects_add_batch', 'ALTER TABLE defects_weekly ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v032_roster_add_batch', 'ALTER TABLE roster ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v033_sop_training_add_batch', 'ALTER TABLE sop_training ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v034_imports_add_batch', 'ALTER TABLE imports ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v035_production_batch_index', 'CREATE INDEX idx_production_batch ON production_weekly (batch_id)'],
  ['v036_defects_batch_index', 'CREATE INDEX idx_defects_batch ON defects_weekly (batch_id)'],
  // ---- M7: effective date, verification, time slider ----
  ['v037_capas_add_batch', 'ALTER TABLE capas ADD COLUMN batch_id VARCHAR(64) NULL'],
  // Why E is still unknown (shown on the Demo tab now, the CAPA panel later).
  ['v038_capas_add_e_reason', 'ALTER TABLE capas ADD COLUMN e_reason TEXT NULL'],
  // FIXED | UNDONE | ESCALATED_CLOSED, for the scorecard; closed_on is the (as-of) date.
  ['v039_capas_add_outcome', 'ALTER TABLE capas ADD COLUMN outcome VARCHAR(32) NULL'],
  ['v040_capas_add_closed_on', 'ALTER TABLE capas ADD COLUMN closed_on DATE NULL'],
  // After a NOT_FIXED, only an SOP version published later can start a new clock.
  ['v041_capas_add_last_reopen_on', 'ALTER TABLE capas ADD COLUMN last_reopen_on DATE NULL'],
  // The station code, so a CAPA stays readable after "Undo import" removes an empty station.
  ['v042_capas_add_station_code', 'ALTER TABLE capas ADD COLUMN station_code VARCHAR(64) NULL'],
  ['v043_capas_backfill_station_code', 'UPDATE capas c JOIN stations s ON s.id = c.station_id SET c.station_code = s.code WHERE c.station_code IS NULL'],
  // The SOP version an approved change publishes, and when (E part a).
  ['v044_sop_changes_add_sop_code', 'ALTER TABLE sop_changes ADD COLUMN sop_code VARCHAR(64) NULL'],
  ['v045_sop_changes_add_new_version', 'ALTER TABLE sop_changes ADD COLUMN new_version INT NULL'],
  ['v046_sop_changes_add_published_on', 'ALTER TABLE sop_changes ADD COLUMN published_on DATE NULL'],
  ['v047_sop_changes_add_batch', 'ALTER TABLE sop_changes ADD COLUMN batch_id VARCHAR(64) NULL'],
  // Each verdict: its E, window, basis (code or total), warnings, next check; simulated = as-of after today.
  ['v048_verdicts_add_details', 'ALTER TABLE verdicts ADD COLUMN details_json TEXT NULL'],
  ['v049_verdicts_add_simulated', 'ALTER TABLE verdicts ADD COLUMN simulated BOOLEAN NOT NULL DEFAULT FALSE'],
  ['v050_verdicts_add_effective_date', 'ALTER TABLE verdicts ADD COLUMN effective_date DATE NULL'],
  // UI redesign: "Check files" validates without writing; "Import N rows" confirms. And what
  // detection found after each import ("1 new problem", "Nothing unusual"), for Past imports.
  ['v051_imports_add_check_only', 'ALTER TABLE imports ADD COLUMN check_only BOOLEAN NOT NULL DEFAULT FALSE'],
  ['v052_imports_add_found', 'ALTER TABLE imports ADD COLUMN found VARCHAR(255) NULL'],
  // ---- M5: Rovo agent ----
  // Root causes the agent proposed (people decide; the CAPA's own cause is not changed). round is
  // the CAPA's reopen count when proposed, so a cause tried before a reopen is known.
  [
    'v053_create_root_cause_proposals',
    `CREATE TABLE IF NOT EXISTS root_cause_proposals (
      id VARCHAR(64) NOT NULL,
      capa_key VARCHAR(64) NOT NULL,
      round INT NOT NULL DEFAULT 0,
      category VARCHAR(32) NOT NULL,
      systemic_cause TEXT NOT NULL,
      reasoning TEXT NULL,
      evidence_json TEXT NULL,
      proposed_by VARCHAR(128) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_rcp_capa (capa_key, created_at)
    )`,
  ],
  // Who drafted an SOP change (the caller's accountId from the invocation context) and when.
  ['v054_sop_changes_add_drafted_by', 'ALTER TABLE sop_changes ADD COLUMN drafted_by VARCHAR(128) NULL'],
  ['v055_sop_changes_add_drafted_at', 'ALTER TABLE sop_changes ADD COLUMN drafted_at DATETIME NULL'],
  // ---- M6: approval, training, shift brief ----
  // The Confluence page version the approval published, the bilingual shift brief page, and what the
  // follow-up after approval did (training tasks, brief, errors), so a retry finishes only what is missing.
  ['v056_sop_changes_add_published_version', 'ALTER TABLE sop_changes ADD COLUMN published_version INT NULL'],
  ['v057_sop_changes_add_brief_page_id', 'ALTER TABLE sop_changes ADD COLUMN brief_page_id VARCHAR(64) NULL'],
  ['v058_sop_changes_add_follow_up', 'ALTER TABLE sop_changes ADD COLUMN follow_up_json TEXT NULL'],
  // Training tasks and proposals go with their CAPA's import batch, so "Undo import" removes them too.
  ['v059_training_add_batch', 'ALTER TABLE training ADD COLUMN batch_id VARCHAR(64) NULL'],
  ['v060_proposals_add_batch', 'ALTER TABLE root_cause_proposals ADD COLUMN batch_id VARCHAR(64) NULL'],
  // Who marked an operator trained on the CAPA panel (null for training.csv rows).
  ['v061_sop_training_add_marked_by', 'ALTER TABLE sop_training ADD COLUMN marked_by VARCHAR(128) NULL'],
  // ---- M8: demo factory. Stations, signals and verdicts carry demo; stations also the demo batch ----
  ['v062_stations_add_batch', 'ALTER TABLE stations ADD COLUMN batch_id VARCHAR(64) NULL'],
  // (v063 was an index that failed on the dev site and was dropped; the name is not reused.)
  // The agent's own Hindi wording of a draft's reason, for the Hindi section of the shift brief.
  ['v064_sop_changes_add_reason_hi', 'ALTER TABLE sop_changes ADD COLUMN reason_hi TEXT NULL'],
  // ---- M9: closing rule, audit packs ----
  // One row per closure: FIXED (the day-90 verdict) or MANAGER (closed without proof, with a reason).
  // The Confluence page is written as a user (page_id null until then: status PENDING).
  [
    'v065_create_audit_packs',
    `CREATE TABLE IF NOT EXISTS audit_packs (
      id VARCHAR(64) NOT NULL,
      capa_key VARCHAR(64) NOT NULL,
      round INT NOT NULL DEFAULT 0,
      basis VARCHAR(16) NOT NULL,
      decided_on DATE NOT NULL,
      decided_by VARCHAR(128) NULL,
      reason TEXT NULL,
      cause_category VARCHAR(32) NULL,
      systemic_cause TEXT NULL,
      status VARCHAR(16) NOT NULL,
      page_id VARCHAR(64) NULL,
      page_title VARCHAR(255) NULL,
      error TEXT NULL,
      claimed_at DATETIME NULL,
      simulated BOOLEAN NOT NULL DEFAULT FALSE,
      batch_id VARCHAR(64) NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_audit_packs_capa (capa_key),
      KEY idx_audit_packs_status (status)
    )`,
  ],
  // The round in which the daily check last flagged the CAPA as closed without proof (flag once).
  ['v066_capas_add_unproven_flagged_round', 'ALTER TABLE capas ADD COLUMN unproven_flagged_round INT NULL'],
  // ---- Pre-video fixes: roster "Replace" (operators not in the file become inactive, Undo restores them) ----
  ['v067_imports_add_mode', 'ALTER TABLE imports ADD COLUMN mode VARCHAR(16) NULL'],
  ['v068_roster_add_deactivated_by', 'ALTER TABLE roster ADD COLUMN deactivated_by VARCHAR(64) NULL'],
  // Weeks an import changed that were already stored (JSON [{ station, week, codes }]): detection checks them again.
  ['v069_imports_add_corrected_json', 'ALTER TABLE imports ADD COLUMN corrected_json MEDIUMTEXT NULL'],
  // ---- Guided tour: one row per user (NEW | LATER | DONE | SKIPPED). Not demo data: Remove demo data keeps it. ----
  [
    'v070_create_user_prefs',
    `CREATE TABLE IF NOT EXISTS user_prefs (
      account_id VARCHAR(128) NOT NULL,
      tour_status VARCHAR(16) NOT NULL,
      updated_at DATETIME NOT NULL,
      PRIMARY KEY (account_id)
    )`,
  ],
  // Uploaded ML station scores (Data tab): every version is kept (rows as JSON, by station code) so
  // an admin can switch back. Real data: demo is always FALSE and Remove demo data never touches them.
  [
    'v071_create_ml_score_versions',
    `CREATE TABLE IF NOT EXISTS ml_score_versions (
      id VARCHAR(36) NOT NULL,
      version INT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT FALSE,
      model_mcc DOUBLE NOT NULL,
      rows_scored INT NOT NULL,
      trained_from DATE NOT NULL,
      trained_to DATE NOT NULL,
      station_count INT NOT NULL,
      rows_json MEDIUMTEXT NOT NULL,
      card_json TEXT NULL,
      file_name VARCHAR(255) NULL,
      uploaded_by VARCHAR(128) NOT NULL,
      uploaded_at DATETIME NOT NULL,
      demo BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (id),
      UNIQUE KEY uq_ml_score_version (version)
    )`,
  ],
  [
    'v072_create_ml_score_events',
    `CREATE TABLE IF NOT EXISTS ml_score_events (
      id VARCHAR(36) NOT NULL,
      action VARCHAR(16) NOT NULL,
      version_id VARCHAR(36) NULL,
      previous_version_id VARCHAR(36) NULL,
      account_id VARCHAR(128) NOT NULL,
      at DATETIME NOT NULL,
      PRIMARY KEY (id),
      KEY idx_ml_score_events_at (at)
    )`,
  ],
  [
    // "Delete version" (M10): a deleted version keeps its number, MCC and dates for the history list;
    // its rows are cleared and it can no longer be used.
    'v073_ml_score_versions_deleted_at',
    'ALTER TABLE ml_score_versions ADD COLUMN deleted_at DATETIME NULL',
  ],
];

/** Names of migrations not yet applied, given the names already applied. */
export function pendingMigrations(appliedNames) {
  const done = new Set(appliedNames);
  return MIGRATIONS.map(([name]) => name).filter((n) => !done.has(n));
}

// Every table the app expects, used by the setup status check.
export const EXPECTED_TABLES = [
  'lines', 'stations', 'production_weekly', 'signals', 'capas', 'sop_changes', 'roster',
  'training', 'verdicts', 'field_complaints', 'ml_station_scores', 'ml_part_scores', 'settings',
  'defects_weekly', 'sop_training', 'imports', 'import_chunks', 'root_cause_proposals', 'audit_packs',
  'user_prefs', 'ml_score_versions', 'ml_score_events',
];

// Default settings from guide part 4 / 6.4. Inserted only if missing, so a user's change survives
// re-running setup.
export const DEFAULT_SETTINGS = {
  minExpected: '5',
  margin: '1.25',
  alpha: '0.05',
  alphaEarly: '0.01',
  briefLanguages: 'en,hi',
  baselineWeeks: '8',
};

/**
 * Applies every pending migration. Must run in the async job queue (DDL can take up to 20 s per
 * statement, longer than a UI resolver may run). Returns the names applied in this run.
 */
export async function runMigrations() {
  let runner = migrationRunner;
  for (const [name, ddl] of MIGRATIONS) {
    runner = runner.enqueue(name, ddl);
  }
  return runner.run();
}

/** Lists migrations already applied on this installation: [{ name, migratedAt }]. */
export async function listMigrations() {
  return migrationRunner.list();
}
