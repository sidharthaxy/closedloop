# ClosedLoop — progress

## Environment (12 Dec 2026)
- Dev site: https://one-atlas-iuuy.atlassian.net (Forge demo site, expires 2027-03-12)
- Forge app id: `ari:cloud:ecosystem::app/139919b1-6e3d-42b1-b684-43e2f97f02fc`, Developer Space "ClosedLoop"
- Local: Node 22.24 (Homebrew `node@22`, first on PATH via `~/.zshrc`), Forge CLI 16.1.0, usage analytics off
- Installed in Jira (required) and connected to Confluence (optional), development environment, app version 3.x
  (3.0.0 deployed with M3; scope change = major version, so `forge install --upgrade` plus
  `forge install -p confluence -s one-atlas-iuuy.atlassian.net -e development`; 4.0.0 with M4, one
  installation for both products, so one `forge install --upgrade` covers both)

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

## M2 — CSV import through the queue
**Scope reconciled with Sidhartha (12 Dec, three answers):** one-file line data (station_code, week_start,
shift, parts, defects) is the main import, with an optional defects-by-code file whose leftover defects count
as `QC_FAIL`; line data creates the lines and stations it names; training.csv holds SOP training records in a
new `sop_training` table (the per-CAPA `training` table stays for M6 tasks).

**Built**
- Migrations v014–v019: `defects_weekly`, `sop_training`, `imports` (status/progress/errors per import),
  `import_chunks` (staging), `lines.code` + unique index.
- `src/engine/csv.js`: line-based CSV parser (quotes, doubled quotes, BOM, CRLF), `chunkLines` (the browser
  and the tests share it). `src/engine/importFormats.js`: the four formats, templates, header matching,
  per-field checks, whole-file checks (duplicates, unknown station/operator, defect codes vs the line total,
  line total vs codes already stored) and `planWrite` (new / changed / unchanged, writes only what differs).
- `src/jobs/importCsv.js` + `src/db/importQueries.js`: `startImport` → `acceptChunk` (resolver, ≤ 90 KB per
  event) → `importChunkJob` (queue). Chunks are staged; the consumer that stores the last one validates the
  whole file and writes it only if there is no error at all (batches of 500, progress in `imports`), then
  deletes the staged chunks. Up to 500 errors are kept (line, column, value, message). After 3 failed
  retries the import is marked FAILED and stops.
- All DB jobs (setup and imports) share the queue concurrency key `db` (limit 1).
- `trigger` on `avi:forge:installed:app` / `avi:forge:upgraded:app` queues setup. Upgrade events come only with
  a major version, so `startImport` also checks for pending migrations, queues setup and the Data tab waits.
- Data tab (Custom UI): choose the file type, import with progress (sending → received → checking → writing),
  result counts, error table with "download the error list", four template downloads, stored counts, recent
  imports. Setup tab keeps the M0 check and now shows pending migrations.
- `npm run samples` writes `samples/` (git-ignored): `line_data_5000.csv` (25 stations on lines L5/L6 × 2
  shifts × 100 weeks, one zero-output week), `defects.csv`, `roster.csv` (IDs only), `training.csv`,
  `line_data_bad.csv` (one of each row error).

**Checked**
- `npm test`: 7 files, 80 tests pass at first (83 after the LIMIT fix, 8 files) (~0.8 s). `tests/importJob.test.js` runs the generated 5,000-row file
  through the browser chunker (3 chunks), the resolver checks and the consumer against an in-memory database:
  5,000 new + 25 stations; second import 0 new / 5,000 unchanged / 0 writes; chunks delivered twice or late
  change nothing; the bad file is rejected with its 8 errors and nothing is written; defects, roster and
  training import and re-import as unchanged; FAILED after the last retry.
- `forge lint`: no issues (trigger keys checked with the Forge MCP: key, function, events).
- `forge deploy -e development`: 2.3.0 deployed (minor version, no reinstall needed).
- **Live check on the dev site (12 Dec, Data tab in the DESIGN project, confirmed in `forge logs`):**
  - 14:10:36 the first import found 6 pending migrations, queued setup, and v014–v019 applied (18 tables).
  - The import then failed on a real bug: Forge SQL rejects a bound `LIMIT ? OFFSET ?`
    (`ERROR 1210: Incorrect arguments to LIMIT`). The in-memory test database could not show it. Fixed in
    f58da19: keyset paging (`seq > ?`, literal `LIMIT`), literal limit in `listImports`, a guard test
    (`tests/sqlQueries.test.js`, any `LIMIT ?`/`OFFSET ?` in `src/db` fails), and the SQL error detail in
    the import message. 83 tests pass.
  - 14:13:18 the same import, retried by the queue on the fixed code: **5,000 rows, 5,000 new, 25 stations
    created**. A failed import recovers on its own once the cause is fixed.
  - 14:14:27 the same file again: **0 new, 0 changed, 5,000 unchanged** (no duplicates, nothing written).
  - 14:16:03 `line_data_bad.csv`: **rejected, 8 errors in 9 rows**; the page lists each error by line and
    column with "Nothing was imported".
  - M2 "done when" is met: a 5,000-row CSV imports, the Data tab shows progress and a final count, and a
    re-import does not duplicate rows.

**Facts from the docs that shaped M2**
- Queue events for a consumer with a timeout over 55 s may be at most **100 KB each** (200 KB per push):
  the 1 MiB in the guide is not reachable, so the browser aims for 64 KB chunks and the resolver refuses
  anything over 90 KB ([async events limits](https://developer.atlassian.com/platform/forge/limits-async-events/)).
- Concurrency counters are per installation and shared across queues
  ([async events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/)).
- Thrown consumer errors are retried with backoff for up to 24 h; `retryContext.retryCount` counts them.
- `avi:forge:upgraded:app` is sent only for major versions
  ([life cycle events](https://developer.atlassian.com/platform/forge/events-reference/life-cycle/)).
- The Custom UI iframe has `allow-downloads`, so template downloads work from a click
  ([Custom UI iframe](https://developer.atlassian.com/platform/forge/custom-ui/iframe/)).
- Forge SQL query policy blocks only SET/SHOW/PREPARE/USE/multi-statement patterns; the upserts here use
  `INSERT … ON DUPLICATE KEY UPDATE col = VALUES(col)`, as M0's settings writes already did live.

**Known issues / decisions for later**
1. An import whose browser tab closes mid-send stays RECEIVING with its staged chunks; nothing is written.
   A cleanup of RECEIVING imports older than a day belongs in the daily job (M4).
2. Re-importing a roster only adds or updates rows; operators missing from the new file are not
   deactivated. Decide before M6 (new joiners get training tasks on re-import).
3. Stations are shared by CSV and demo data. "Remove demo data" (demo milestone) must not delete a demo
   station that CSV rows use. The samples use lines L5/L6 to stay clear of the demo's Line 2.
4. Detection (M4) must apply the QC_FAIL rule: per station-week-shift, codes from `defects_weekly`, plus
   `QC_FAIL` = total defects − coded defects when that is above zero.
5. `training.csv` rejects operators not on the roster, so the roster must be imported first (said in the UI).

## M3 — Setup tab: Jira project, issue types, QMS space, SOP template
**Built**
- `src/setup/content.js` (pure): base keys and names, the 9-item checklist, next-key/name candidates
  (CAPA → CAPA2 …, "CAPA" → "CAPA (ClosedLoop)" …), page bodies. Every object Setup makes carries
  "Created by ClosedLoop" in its description (the ownership mark).
- `src/setup/steps.js` (no Forge imports): one function per item, check-only or apply. Ownership: an object is
  ClosedLoop's if its id is in settings `setup.state` or its description has the mark; anything else is never
  touched, and if it holds the key or name ClosedLoop wanted, the next free one is used. Deleted objects are
  recreated; marked objects are adopted if the saved state is lost. A check never writes; a run saves settings
  only if something changed (so a second run makes zero writes, Jira, Confluence or SQL).
- Checklist: company-managed project (business, task-tracking template; lead = the clicking user from the
  invocation context), issue types CAPA and Training task, ClosedLoop's own issue type scheme
  "ClosedLoop issue types (KEY)" assigned to that project, space QMS (or next free key) with pages SOPs,
  Shift briefs, Audit packs under the homepage and "SOP template" under SOPs (details table plus the step table
  Step | Instruction | Key point | Reason).
- Settings written: `setup.state` (ids, keys, names and a `created` log of everything Setup made, for re-runs and
  for "Remove demo data"), `capaProjectKey`, `qmsSpaceKey` (the keys the rest of the app must use).
- `src/jira/setup.js`, `src/confluence/setup.js`: REST calls via `api.asUser()`. Resolvers `getSetupSteps` and
  `runSetupStep` (one item per call, well under the resolver limit; queues DB setup first if migrations pend).
- Setup tab: checklist above the database section, with a tick per item, "Waiting" for items behind an earlier
  one, a red message saying what to do for missing permissions (Administer Jira; Create spaces; ClosedLoop not
  installed in Confluence), "Open" links, and a summary ("N items created" / "nothing was changed").
- Manifest: scopes `read:jira-work`, `manage:jira-configuration`, `write:confluence-space`,
  `read:space:confluence`, `read:page:confluence`, `write:page:confluence`, each checked with the Forge MCP
  `get-api-required-scopes`; `app.compatibility` jira required, confluence optional.

**Checked**
- `npm test`: 94 tests in 9 files pass. `tests/setup.test.js` runs on a fake site seeded like a Codegeist site
  (a CAPA project, a QMS space, a "CAPA" issue type, none ClosedLoop's): first run creates all 9 with CAPA2,
  "CAPA (ClosedLoop)", QMS2; seeded objects are byte-identical afterwards; second run = zero writes and zero
  settings saves; lost state → adopts, no duplicates; deleted project → recreated; hidden space key skipped;
  non-admin → Jira items blocked with the message and nothing written in Jira; no create-space permission and
  "not installed in Confluence" give their messages.
- `forge lint`: no errors (major-version approval only). Deployed 3.0.0; Jira install upgraded; installed in
  Confluence on the dev site.
- **Live (12 Dec 2026, Sidhartha):** one click took the Setup tab to all 9 ticks green; the second click reported
  "All set. Everything was already in place; nothing was changed." Keys CAPA and QMS were free on this site (the
  seeded spaces such as DESIGN use other keys), so Setup kept them: project "ClosedLoop CAPA" (CAPA), scheme
  "ClosedLoop issue types (CAPA)", space "Quality Management (ClosedLoop)" (QMS). Setup only creates objects, plus
  one scheme assignment on its own project, so seeded projects and spaces were not written to. `forge logs`: no
  setup errors. The free-key path (CAPA2/QMS2) is covered by the offline tests only.
- Note: installing into Confluence fired `avi:forge:installed:app` again; the queued DB setup ran as a no-op.

**Facts from the docs that the guide did not foresee**
- A Jira app may call Confluence only if it declares `app.compatibility` (Confluence optional) and is also
  installed in Confluence: a judge must run a second install step (Atlassian's admin UI offers "connect to
  Confluence" after the Jira install). Multi-app compatible apps can be listed on Marketplace only as paid apps;
  Codegeist uses a distribution link, so this does not block us. Install-path note for the README (M9).
- Creating a project needs the Administer Jira global permission and creating a space needs "Create spaces";
  no org admin is needed. Confluence v2 create-space is RBAC-only, so the v1 endpoint is used.
- Project properties would need `manage:jira-project` and space properties more scopes; the ownership mark in
  descriptions plus settings replaces both.

**Known issues**
1. The CAPA workflow validator (block Done unless FIXED) is not part of Setup yet; guide 6.2 has it as a manual
   step, M9.
2. Pages are matched by title inside ClosedLoop's own space; a user page with the same title there would be
   adopted. Acceptable: the space is ClosedLoop's.
3. If an admin later renames ClosedLoop's project key, `capaProjectKey` updates on the next Setup check-and-run.

## M4 — detection opens CAPA issues
**Built**
- `src/engine/detection.js` (pure, added to M1's rules):
  - `buildSeries`: per station and shift, the total defect rate and one series per defect code (from
    `defects_weekly`; defects not broken down are QC_FAIL, so a station without a breakdown has QC_FAIL = total).
  - `scanSeries`: walks a series week by week against the 8 weeks with output before the week; while a spike goes
    on the baseline stays before the spike start; weeks that signalled stay out of later baselines; off until
    there are 4 baseline weeks. A code series needs at least 5 (minExpected) defects in its baseline (volume rule).
  - `drivingCode`: a total-rate signal is credited to the code with the most defects above its own baseline.
  - `capaNumbers`: baseline n0, x0, p0 and spike window n, x, ps for the CAPA's code (x = code defects, n = parts).
  - `detectStation`: each week is evaluated once (`stations.scanned_through`); a station's first scan reports
    only its latest week, so importing history never opens CAPAs for old noise.
  - `planActions`: one CAPA per station + defect code; signals for a code with an open CAPA are attached;
    WATCH (< 5 expected defects) is recorded only.
- `src/jobs/detect.js` (queue job, as the app): creates the CAPA issue (type from Setup, project
  `capaProjectKey`) with the `closedloop` property in the same request (guide 6.2 shape plus stationCode, shift,
  defectCode and the detection that opened it), inserts the `capas` row (baseline and spike windows, n0, x0,
  spike_n, spike_x, ps), records signals (CAPA / ATTACHED / WATCH), and comments on an open CAPA with the new
  numbers instead of opening a duplicate (spike window extended for the CAPA's own shift). Signal ids are a hash
  of station, shift, series and week. A claim (OPENING) left by a run that stopped is finished from the Jira
  issue found by its property, or dropped and re-evaluated. A CAPA deleted in Jira no longer counts as open.
  Without Setup it evaluates nothing and says "run Setup first".
- Runs after each line data or defects import (job queued by the import, `db` concurrency key), and from
  "Run detection" on the Data tab. The Data tab sends line data with an optional defects file; detection then
  runs after the defects file (`imports.run_detection`), so the CAPA gets the right code, not QC_FAIL.
- Data tab: Detection section with the last run (CAPAs opened and attached, with links), and the latest 30
  signals: week, station, shift, series, rules, defects/parts, rate, baseline, expected defects, result, CAPA.
- Migrations v020–v029 (one column each): signals shift, series_code, parts, defects, details_json; capas
  shift, spike_n, spike_x; stations scanned_through; imports run_detection. Setting `baselineWeeks` = 8.
- Scope added: `write:jira-work` (POST issue with properties, POST comment; checked with the Forge MCP).
  `read:jira-work` covers GET issue and GET search/jql.
- Fixture: `npm run fixture:m4` writes `samples/m4_production.csv`, `m4_defects.csv` (20 weeks to
  2026-11-30) and `m4_week2_production.csv`, `m4_week2_defects.csv` (2026-12-07). Hand-checked numbers are in
  the script header.

**Checked**
- `npm test`: 120 tests in 11 files pass. `tests/detectJob.test.js` sends the fixture through the real import
  code (chunks, checks, writes) and runs the real job against an in-memory Jira: exactly one CAPA (L2_S32 shift
  B, TORQUE_LOW, baseline 2026-10-05..11-23, n0 15,600, x0 80, 0.513%; spike 48/1,950 = 2.46%; WE1), the total
  rate of the same week attached to it; L2_S40 only WATCH (1.0 expected defect); detection again → nothing;
  re-import + detection → nothing; week 2 → attached with one comment, spike window 3,900 parts / 94 defects;
  deleted issue → new CAPA; no Setup → waits; stopped runs → no duplicate issue. The M2 L5/L6 sample data
  (steady noise) opens no CAPA.
- Simulation before deploying: with a "latest 4 weeks" window the L5/L6 noise would have opened 2 false CAPAs
  (L5_S8, L6_S10); evaluating each week once avoids that, so that design was chosen.
- `forge lint`: no errors. Deployed 4.0.0, Jira install upgraded; v020–v029 applied on the dev site (logs).
- **Live (12 Dec 2026, Sidhartha; confirmed in `forge logs`):**
  - 15:04 fixture imported as a pair (line data 60 rows, 2 stations created; defects 80 rows); detection after
    the defects file only: 27 stations evaluated (L5/L6 included, no false CAPA), **1 CAPA opened: CAPA-1**
    "L2_S32 shift B: TORQUE_LOW defect rate 2.46% vs baseline 0.513%" (baseline 2026-10-05.., 15,600 parts,
    80 defects), **2 WATCH** (L2_S40), reporter = the app.
  - 15:06 "Run detection" twice: 0 new weeks, nothing created.
  - 15:09 week 2 imported as a pair: 0 CAPAs opened, **2 signals attached to CAPA-1** with a comment.
- After the check: a remove (×) button next to each chosen file on the Data tab (the native picker has none).

**Known issues**
1. A week is evaluated once: if a later import corrects an already evaluated week, it is not re-evaluated.
2. Line data imported alone (without its defects file) opens CAPAs as QC_FAIL; the Data tab explains this.
3. The CAPA's numbers are for the shift that signalled. Which shifts the verdict uses (M7) is still to decide;
   CLAUDE.md says x = code defects, n = parts.
4. Signals and CAPAs from detection are `demo = false`; M8 must tag them from demo data.
5. The fixture uses L2_S32, the demo story's station, as CSV data. Before M8, decide whether to keep it (CSV
   data is not removed by "Remove demo data").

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
M4 is done and checked live. M5 when Sidhartha says so.
