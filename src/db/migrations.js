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
];

// Every table the app expects, used by the setup status check.
export const EXPECTED_TABLES = [
  'lines', 'stations', 'production_weekly', 'signals', 'capas', 'sop_changes', 'roster',
  'training', 'verdicts', 'field_complaints', 'ml_station_scores', 'ml_part_scores', 'settings',
];

// Default settings from guide part 4 / 6.4. Inserted only if missing, so a user's change survives
// re-running setup.
export const DEFAULT_SETTINGS = {
  minExpected: '5',
  margin: '1.25',
  alpha: '0.05',
  alphaEarly: '0.01',
  briefLanguages: 'en,hi',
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
