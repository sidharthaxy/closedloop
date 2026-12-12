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
- Table proof (12 Dec, 13:30 UTC): "Run setup" on the ClosedLoop page (DESIGN space) shows `SHOW TABLES` =
  `__migrations` (Forge's tracker) + all 13 tables, "All tables exist". `forge logs` confirms:
  `[setup] job deb24c7c… tables=[__migrations, capas, … verdicts] missing=[]`.
- Bug found and fixed: Run setup was clicked twice, two setup jobs ran 0.6 s apart and both ran
  `migrationRunner`, so `__migrations` holds duplicate names (page showed "18 applied"). Harmless here
  (`IF NOT EXISTS`, nothing missing). Fix: setup jobs are pushed with `concurrency: { key: 'setup', limit: 1 }`,
  the button is disabled from the click until the job finishes, and the page counts distinct names.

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

## Decisions and the doc each came from
Checked 12 Dec 2026 against developer.atlassian.com (web pages; the Forge MCP server was installed afterwards and
is used from the next session on to re-check keys before they are written).

| Decision | Source |
|---|---|
| `sql: - key: main, engine: mysql`; one sql module per app | [sql module](https://developer.atlassian.com/platform/forge/manifest-reference/modules/sql/) |
| No foreign keys, one statement per query, avoid AUTO_INCREMENT; SELECT 5 s, DML 10 s, DDL 20 s; 128 MiB dev | [Forge SQL](https://developer.atlassian.com/platform/forge/storage-reference/sql/), [SQL limits](https://developer.atlassian.com/platform/forge/limits-sql/) |
| DDL via `migrationRunner.enqueue(name, ddl).run()`, tracked by name, from an async consumer; `list()` | [SQL schema management](https://developer.atlassian.com/platform/forge/storage-reference/sql-api-schema/); API checked in `@forge/sql` 4.0.12 typings |
| `consumer: queue + function` (not the deprecated `resolver: {function, method}`); handler gets `event.body`, `event.jobId` | [consumer module](https://developer.atlassian.com/platform/forge/manifest-reference/modules/consumer/), [async events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/); `@forge/events` 3.0.12 typings |
| `push({ body, concurrency: { key, limit } })` for single-flight setup | [async events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/); `PushEvent` type in `@forge/events` |
| `timeoutSeconds: 900` on job-runner (range 1–900, consumers and scheduled triggers only) | [function module](https://developer.atlassian.com/platform/forge/manifest-reference/modules/function/), [invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/) |
| `jira:projectPage` keys: key, title, resource, resolver.function | [jira:projectPage](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-project-page/) |
| `runtime.name: nodejs22.x` (valid; nodejs26.x is the recommended value), arm64 | [manifest reference](https://developer.atlassian.com/platform/forge/manifest-reference/) — kept 22 per CLAUDE.md |
| No scopes yet: Forge SQL and the queue need none (lint, deploy and the live run all pass without `storage:app`) | [Forge scopes](https://developer.atlassian.com/platform/forge/manifest-reference/scopes-forge/) + live test |
| `forge install --demo-site` | [forge install](https://developer.atlassian.com/platform/forge/cli-reference/install/) |
| Custom UI build served from a sub-path → Vite `base: './'` | Forge Custom UI resources (relative asset paths) |

## Tooling
- `forge skills install --agent claude --scope project`: 7 Forge skills in `.claude/skills/`, Forge and ADS MCP
  servers in `.mcp.json` (remote, mcp.atlassian.com). Loaded in new Claude Code sessions.

## Decisions by Sidhartha (12 Dec 2026)
1. **Defect codes** (replaces the "dominant code in the spike window" proposal, which is dropped):
   - `production_weekly` keeps parts made (plus total defects) per station, week and shift.
   - New table `defects_weekly`: station_id, week_start, shift, defect_code, defects, source, demo.
   - CSV import takes two files: `production.csv` (station_code, week_start, shift, parts) and `defects.csv`
     (station_code, week_start, shift, defect_code, defects). Validation: defects for a station-week-shift never
     exceed its parts.
   - Detection runs on each station's total rate and on each defect code with enough volume. A CAPA is keyed by
     station + the defect code that drove the signal; matching open CAPAs uses that key.
   - A CAPA's verdict uses x = defects of that code, n = parts.
   - Outside-derived data has no defect codes and imports with the single code `QC_FAIL`.
2. **Migrations on install**: add a `trigger` on `avi:forge:installed:app` and `avi:forge:upgraded:app` that runs
   the migrations, so a judge's install has the schema at once. "Run setup" stays as a manual re-run.
   `storage:app` stays out of the manifest unless something fails without it (it is not declared today).
3. Guide 8.1 still lists Dhrutinandan as builder; CLAUDE.md (Sidhartha alone) is followed.

## Re-check of M0 manifest keys with the Forge MCP server (12 Dec 2026)
All M0 keys still match (`jira:projectPage`, `consumer` with `function`, `sql` mysql, `function` with
`timeoutSeconds` 1–900, Custom UI resource directory, `runtime` nodejs22.x + arm64). Notes:
- Function keys are capped at 23 characters (ours: 11 and 10).
- MCP sources disagree on runtimes: manifest reference lists 22/24/26 with `nodejs26.x` recommended (Node 20 EOL
  30 Apr 2026); the MCP manifest guide (Oct 2025) still says 20/22/24. `nodejs22.x` is valid in both; kept.
- `consumer.crossVersion` was removed after 21 Nov 2025; never used here.
- `npm test` 42/42 pass, `forge lint` no issues.

## Next step
M2 when Sidhartha says so: `defects_weekly` migration, two-file CSV import through the queue with the
defects-vs-parts check, the install/upgrade migration trigger (check `trigger` keys with the Forge MCP first).
