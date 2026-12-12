# ClosedLoop — progress

## Environment (12 Dec 2026)
- Dev site: https://one-atlas-iuuy.atlassian.net (Forge demo site, expires 2027-03-12)
- Forge app id: `ari:cloud:ecosystem::app/139919b1-6e3d-42b1-b684-43e2f97f02fc`, Developer Space "ClosedLoop"
- Local: Node 22.24 (Homebrew `node@22`, first on PATH via `~/.zshrc`), Forge CLI 16.1.0, usage analytics off
- Installed in Jira, development environment, app version 2.x

## M0 — skeleton and database
**Built**
- `forge create -t jira-project-page-custom-ui`, reshaped into the CLAUDE.md layout (template sample code and
  its `AGENTS.md` removed; that file mandates UI Kit, which conflicts with the guide's Custom UI pages).
- `manifest.yml`: `sql` (main, mysql), `consumer` jobs-consumer on queue `closedloop-jobs`, functions
  `ui-resolver` and `job-runner` (900 s), placeholder `jira:projectPage` "ClosedLoop" with resource `dashboard`.
- `src/db/migrations.js`: the 13 tables of guide 6.4 via `@forge/sql` `migrationRunner` (tracked by name, one
  statement each, `CREATE TABLE IF NOT EXISTS`, VARCHAR(64) ids, no AUTO_INCREMENT, no foreign keys).
- `src/jobs/runSetup.js`: queue job that runs migrations, inserts default settings if missing, then runs
  `SHOW TABLES` and logs/saves the result. Triggered by resolver `runSetup`; `getSetupStatus` returns the live
  `SHOW TABLES` list, applied migrations and the last run.
- `static/dashboard`: Vite + React 18 placeholder page with "Run setup" and the table list.

**Schema additions to guide 6.4 (all additive)**
- `demo BOOLEAN` on every table except `settings`, so "Remove demo data" deletes exactly what the demo created.
- Primary keys where 6.4 gives none: roster (operator_id, station_id, shift), training (capa_key, operator_id),
  ml_station_scores (station_id), ml_part_scores (part_id).
- `signals.defect_code`, so a signal can be attached to an open CAPA with the same station and defect code.
- Secondary indexes for the expected lookups; `lines` quoted with backticks (reserved word in MySQL/TiDB).

**Checked**
- `forge lint`: no issues. `forge deploy -e development`: deployed. `forge install --demo-site --product jira`: done.
- Table proof: PENDING. Needs one click on "Run setup" on the ClosedLoop page (the Forge CLI has no remote SQL
  command). Afterwards the page shows the `SHOW TABLES` result and `forge logs` shows the `[setup]` line.

## M1 — engine with tests
**Built** (`src/engine`, no Forge imports)
- `stats.js`: `logFactorial` (exact table < 1024, Lanczos above), `binomUpperTail` (log space, sums from the
  side away from the mode, early stop), `wilsonUpper`, `pChartLimits` (clipped to [0, 1]).
- `verdicts.js`: `verdict()` in the exact order of guide part 4; returns verdict, reason, p0, p1, upper95,
  pValue, expectedDefects, alphaUsed, margin, minExpected, moreParts (parts still needed when NOT_ENOUGH_DATA).
- `detection.js`: `detectSignals()` with WE1 (3σ), WE2 (2 of 3 beyond 2σ, high side), WE3 (8 above centre),
  zero-output weeks dropped before any rule, WATCH when expected defects < 5; `selectBaseline()` (last 8 output
  weeks before the spike, skipping excluded windows).
- `effectiveDate.js`: `coverageDate()` (integer-percent threshold), `effectiveDate()` = later of SOP day and
  90% coverage day, null when either is unknown.

**Checked**
- `npm test`: 4 files, 42 tests pass, ~0.2 s. Reference values from exact rational arithmetic (Python
  `fractions`) and hand working in the test comments.

## Known issues / decisions for Sidhartha
1. Data model gap: `production_weekly` has no defect code, but detection must match CAPAs on
   line/station/**defect code**. Proposal: keep weekly totals per station/shift for rates, and take the defect
   code from the import (dominant code in the spike window) into `signals.defect_code` and `capas.defect_code`.
   Decide before M2 (CSV import format).
2. Migrations run only from "Run setup". The Forge docs recommend running DDL on `avi:forge:installed:app`
   and `avi:forge:upgraded:app`. Proposal for M3: add that trigger so a judge's install has the schema at once.
3. Guide 8.1 still lists Dhrutinandan as builder; CLAUDE.md (Sidhartha alone) is followed.

## Next step
Click "Run setup" to finish the M0 table check, then M2 (CSV import through the queue) when you say so.
