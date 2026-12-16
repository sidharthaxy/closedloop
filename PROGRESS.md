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

## M7 — import batches with Undo, effective date, verification, time slider
**Built**
- **Import batches.** Every import has a batch id stored on each row it writes (production, defects, roster,
  sop_training, sop_changes; migrations v030–v050, one column each). A defects file sent with line data joins
  the line import's batch. Re-importing an unchanged file "claims" rows stored before batches existed (counted
  as "older rows added to this batch"), so the M4 fixture can be undone after re-importing it.
- **Undo import** (`src/jobs/undoImport.js`, Data tab button with an inline "Remove this data?" confirmation):
  deletes the batch's rows and defect rows left without line data; re-runs detection over the weeks already
  evaluated (from the earliest recorded signal) and dismisses signals it no longer finds; closes in Jira
  (comment, Done, property stage UNDONE; never deleted) every CAPA whose signals are all dismissed or that the
  batch created; comments on a CAPA that lost only some weeks; removes stations and lines left empty; moves
  `scanned_through` back so a re-import is evaluated again. A dismissed signal found again counts as new. A
  CAPA is marked UNDO_PENDING before Jira is called, so after a Jira error Undo can be run again and finishes.
- **Working date** (`src/lib/asOf.js`): `settings.simDate` if set, else today (UTC). Detection now reads only
  weeks up to it.
- **Verification engine** (`src/engine/verification.js`, pure): effective date with a stored reason when
  unknown (no approved SOP change, published after the date, no active roster, or "X of Y active operators
  trained on SOP vN; 90% = R needed" — unknown training is not zero; only the change's version or later, by the
  date, active roster only); checkpoints 30/60/90/120; post-fix window E..E+checkpoint skipping zero-output weeks;
  basis = the CAPA's defect code, or all defects in every window (baseline, spike, post) when a post-fix week
  has defects but no breakdown, with the weeks listed; "moved, not fixed" (same code at the CAPA's other shifts
  and at the next station on the line, Not fixed rule, only when this CAPA improved); shared credit (another
  CAPA at the station whose E or SOP publication falls in the window; noted as a joint verdict); `decide()`.
- **Verification job** (`src/jobs/verify.js`): `runVerification(asOf)` lists CAPAs in Investigate / Verify /
  Wait / Closed-by-hand and queues them 5 per `verifyBatch` event. Per CAPA: E (comment "clock started" when
  set, "clock not started: reason" when the reason changes), then every due checkpoint in order, each on its
  own weeks: verdicts row (keyed by CAPA + E + day, so never twice; `simulated` when the date is after today;
  `details_json` with basis, windows, moved, joint, next check), Jira comment (n1, x1, p1, p0, ps, Wilson upper,
  1.25×p0, exact binomial p-value, alpha used, expected defects, next check date, simulated note), property
  update, and: FIXED → Done, outcome FIXED (for the scorecard); NOT_FIXED → In Progress category, reopen_count+1,
  clock stopped until a newer approved SOP change; second reopen or no verdict at day 120 → escalated.
  A CAPA closed by hand stays "closed by hand" while Holding/Inconclusive and is still verified.
- **Daily trigger**: `scheduledTrigger` `daily-check` (interval day) → `index.onDaily`: verification and
  detection as of the working date. Keys checked against the scheduled-trigger manifest reference.
- **Resolvers**: getAppState, setSimDate (runs verification), clearSimDate (date only), runVerification,
  getVerificationState, undoImport, loadM7Fixture (refused unless `getAppContext().environmentType` is
  DEVELOPMENT; the Demo tab hides the button too).
- **UI**: a yellow "Simulated date: … [Back to today]" banner above the tabs on every tab; new **Demo** tab:
  slider (today to +150 days) with "Go to date", "Day 30/60/90/120" of a chosen CAPA, "Run verification now",
  the last run, a CAPA table (stage, E or why it is empty, day, last verdict, next check, reopens) and recent
  verdicts; dev-only "Load M7 test fixture".
- **Fixture** (`src/demo/m7Fixture.js` + `src/jobs/loadM7Fixture.js`, dev only): line L9, shift A, 2,000 parts a
  week, built around the real today T: 8 baseline weeks, 2 spike weeks, 2 fix weeks, 20 future weeks. L9_S1
  TORQUE_LOW (0.50% → ~0.35%), SOP-L9-S1 v5 published T−2; L9_S2 MISSING_CLIP (0.40% → 0.50%, then 0.60%),
  closed earlier as operator error, SOP-L9-S2 v3 re-issued for a refresher on T. 10 active operators + 1 inactive
  per station (ids only), 9 trained on T → E = T for both. All rows in one batch: Undo import removes it.

**Checked (offline)**
- `npm test`: 165 tests in 14 files pass. New: `verification.test.js` (24: E and its reasons, checkpoints,
  windows, code/total basis, moved, shared credit, decide; the fixture's verdicts for every weekday as T),
  `verifyJob.test.js` (12: fixture job; day 0 clock; day 30 L9_S1 Holding with n1 10,000 / x1 35 and L9_S2
  Inconclusive; day 60 L9_S2 Not fixed, reopened with the right comment; day 90 L9_S1 Fixed → Done; jump to day 90
  = same verdicts; repeat run changes nothing; second reopen escalates; missing training; total fallback; moved;
  shared credit; stale batch skipped), `undoImport.test.js` (6: batches, claiming, undo of the M4 data closes
  CAPA-1 and removes the stations, undo of week 2 keeps CAPA-1 open and re-import attaches again, fixture undo,
  resumable after a Jira error).
- `forge lint`: no issues. Deployed 4.2.0 (minor, no new scopes, no reinstall). The new migrations run through
  the setup job, which the Demo tab and imports queue when they see pending migrations (or "Run setup").

**Live (12 Dec 2026, Sidhartha; confirmed in `forge logs`)**
- 16:38 fixture loaded (CAPA-2 = L9_S1, CAPA-3 = L9_S2), clock started as of 2026-12-12.
- 16:39 slider: day 30 (2027-01-11) CAPA-2 **Holding**, CAPA-3 **Inconclusive**; day 60 (2027-02-10) CAPA-2
  Holding, CAPA-3 **Not fixed → reopened**; day 90 (2027-03-12) CAPA-2 **Fixed → Done**. Back to today checked.
- 16:42 Undo import of the fixture: 256 rows removed, both L9 stations removed, CAPA-3 closed (CAPA-2 was Done).
- Found: undoing `m4_week2_defects.csv` (imported before batch ids existed) removed 0 rows but marked the import
  Undone. Fixed in 4.4.0: such imports show "Before batches: import again to undo" and the resolver explains it.
  L2_S32 / CAPA-1 are still on the site.
- UI fix 4.3.0: the slider no longer jumps back to the old date before moving.

**Live check steps (as run)**
1. Setup tab → Run setup (applies v030–v050), or let the Demo tab trigger it.
2. Demo tab → Load M7 test fixture → two CAPAs; both get "Verification clock started" (E = today).
3. Day 30 → L9_S1 Holding, L9_S2 Inconclusive. Day 60 → L9_S1 Holding, L9_S2 Not fixed: reopened (In Progress)
   with the numbers comment. Day 90 → L9_S1 Fixed and Done. Banner on every tab; Back to today clears it.
4. Data tab → Undo import on "M7 test fixture" closes both fixture CAPAs. Then re-import the m4 pairs (claims the
   old rows) and undo both batches to clear L2_S32 (CAPA-1 closes with an "Import undone" comment).

**Known issues / decisions to confirm**
1. Shared credit is recorded and shown as a joint verdict, but each CAPA's verdict still uses its own numbers
   (guide 4 says "one joint verdict"; a pooled test is not specified).
2. The post-fix window includes weeks whose start date is on or before the check date (the "week_start <=
   asOf" rule), so a week that started on the check day counts in full.
3. "Back to today" does not undo simulated verdicts, comments or transitions (Sidhartha's choice); they are
   marked simulated. Undo import / Remove demo data clean up.
4. The daily trigger also runs detection as of a simulated date while one is set; future demo weeks can then
   signal (attached to the open CAPA, never a duplicate).
5. The fixture's "operator error" CAPA has an approved SOP re-issue, because E needs a published SOP version
   (guide 4); M8's demo data must do the same.

## UI redesign (design/ boards) — both pages on the Atlassian Design System (4.5.0, 12 Dec 2026)
What was built
- ClosedLoop page rebuilt with ADS components and tokens (`@atlaskit/button/new`, tabs, lozenge, section-message,
  progress-tracker, range, progress-bar, spinner, heading, primitives with xcss, tokens). `view.theme.enable()` +
  css-reset: Jira's own font (`font.body` / `font.heading.*`), light and dark themes from the same tokens.
  Tabs: Overview, Problems, Data, Demo, Setup. Wording, plain-sentence-first layout and "Show the statistics" kept.
- Overview: six stage cards, "Needs your attention" (new spike / reopened / waiting for approval / manager),
  rate chart (p-chart band from the CAPA's baseline, red weeks outside, hover tooltip), "Fixes that held".
- Problems: every CAPA with its stage and last check, and the stations being watched (WATCH signals).
- Data: "Check files" first (new CHECKED import status: validated, nothing written), then "Import N rows" or
  "Fix the file first"; production file + optional bad parts by type in one batch; roster and training with the
  same check step; Past imports with "What it found" (set by detection after each import) and Undo.
- Demo: 6-step checklist from real data, slider counted in days after the fix went live (latest effective date),
  Today / Day 30 / 60 / 90, CAPA cards with verdict badges, statistics table behind "Show the statistics".
- CAPA panel (new, `jira:issuePanel` `capa-panel`, shown only on issues with the `closedloop` property): headline,
  progress, normal / spike / after-fix numbers, cause and training by shift, SOP change, day 30/60/90 proof.
- The page moved from `jira:projectPage` (a tab in every project) to one `jira:globalPage` (Apps menu). Limiting the
  project page to the CAPA project would need `manage:jira-project` (new scope, admin consent) and could not show
  Setup before the project exists. No scope change.
- Backend: `src/lib/present.js` (pure: all page wording), `src/resolvers/pages.js` (getOverview, getProblems,
  getDemo, getCapaPanel), migrations v051/v052 (imports.check_only, imports.found).

How it was checked
- `npm test` 187 pass (new: present.test.js, importCheck.test.js). `forge lint` clean. Both Vite builds. Deployed 4.5.0.
- Local screenshots: both pages rendered with `@forge/bridge` mocked by data from the real M7 fixture job, real
  verification at day 0 / 30 / 60 and the real presenter (not committed). Light and dark checked.

Known issues / not built yet
- ADS MCP server calls timed out (~300 s each); component props were checked against the installed @atlaskit types.
- Scorecard tab not built (later milestone). Approve / Reject, the agent's cause, and the demo factory buttons are
  shown disabled with the milestone that brings them (M5, M6, M8).
- Imports stay all-or-nothing: with any row to fix, only "Fix the file first" is offered.
- Not yet looked at live in Jira: the Apps-menu page and the issue panel button on CAPA-1.

## Visual fix — pages restyled to survive Forge's content security policy (4.6.0, 13 Dec 2026)
Problem (Sidhartha's live screenshots): no card borders, padding or gaps, and badly sized text.
Root cause: Forge Custom UI's content security policy blocks `<style>` tags injected at runtime. The xcss
primitives (Box, Stack, Inline, Text) inject their CSS that way, so all of it was dropped. The local screenshots
were served with no policy, which hid this.

What was built
- `static/dashboard/src/global.css`: a static design system (cards, type scale, layout, stage colours, tables,
  chart, panel) on ADS `--ds-*` token variables with fallbacks. A static stylesheet is always allowed.
- `ui.jsx` and every tab rewritten on those classes; primitives and xcss are no longer used. ADS button, tabs,
  lozenge, section-message, range and spinner stay.
- Rate chart colours moved from SVG attributes into CSS classes: `var()` in an attribute rendered black.
- `permissions.content.styles: [unsafe-inline]` (Forge manifest docs; not an OAuth scope, no admin consent),
  so the remaining ADS components get their own styles too.
- The Problems tab lists each watched station-shift-week once. Panel checkpoint dates now read "5 Mar 2027".

How it was checked
- 187 tests pass; `forge lint` clean; both builds; deployed 4.6.0 (install up to date, no upgrade needed).
- Local screenshots now served under a Forge-like policy (`style-src 'self'`). Strict and inline modes, light and
  dark, page and panel.

## M5 — Rovo agent and its 10 actions (5.0.0, 14 Dec 2026)
What was built
- `rovo:agent` closedloop-agent, "ClosedLoop Quality Agent" (25 characters), prompt from `prompts/agent.md`
  (guide 6.5 outline, in the UI's voice) as a resource, and the guide's three conversation starters.
- Ten `action` modules (guide 6.5 table), one handler file each in `src/actions/`, one function each
  (`act-*`; function keys at most 23 characters, per forge lint). Shared code: `common.js`
  (caller, error objects, 25 s budget, not-set-up check), `views.js` (pure results), `capaData.js`.
- The caller comes from the handler's second argument, `context.principal.accountId` (Forge "Function
  arguments" page; the action page says the context carries the accountId). It is never read from the payload.
  A CAPA key missing from the inputs falls back to `payload.context.jira.issueKey` when chatting on an issue.
- Results: compact JSON with units ("bad parts per 100 parts made"), evidence ids on every number,
  a `source` list, `asOf` and `simulatedDate`. A failure is `{ ok: false, error: { code, message } }`, never a throw.
  - get-capa-evidence: defect code, PER_CODE or TOTAL verdict basis, normal / spike / after-fix per 100, rate by
    shift in the spike and normal weeks, SOP code and version in force, and training coverage per shift
    (trained / not trained / unknown).
    - Version in force: the latest approved change published by the working date, else the highest version
      in sop_training.
    - SOP code: from an SOP change at the station, else SOP-<line>-<station>.
  - get-verdict: latest verdict with n1, x1, p1, upper 95%, p-value, the next check date and the simulated date.
  - rank-stations: ML_SHAP with MCC, rows scored and training range when ml_station_scores has rows for the
    line, else FAILURE_RATE with a note saying no ML scores are loaded.
- Guardrails in code (`src/engine/rootCause.js`, `src/actions/*`):
  - propose-root-cause rejects:
    - operator or human error without a systemic cause;
    - blame-only causes, for any category;
    - after a reopen, a cause already tried (a CAPA closed as operator error counts as training tried);
    - training alone proposed twice;
    - operator ids in any text.
  - draft-sop-change resolves every evidence id against the database (and the SOP page it read) and rejects
    unknown ones.
  - create-training-tasks refuses until the change is APPROVED.
  - No action transitions an issue, approves a change or publishes a page; the shift brief is a Confluence draft.
- Writes happen as the user: proposal comment, training tasks, SOP page read, brief draft. Proposals go to a new table
  `root_cause_proposals` (v053). The CAPA's own cause is not changed: people decide. sop_changes gained
  `drafted_by` and `drafted_at` (v054, v055).
- get-sop-steps reads the current SOP page in Confluence as the user (one GET): the SOP lives there, and a
  draft must record the page version it came from (guide 6.3).
- Dev agent fixture (Demo tab, "Load agent fixture"): four CSV files sent through the real import code
  (`finishImport`: same checks and write plan as the Data tab) as one batch, then real detection.
  - Line 2: L2_S35, L2_S36, L2_S37, 12 weeks.
  - L2_S35 shift B: TORQUE_LOW 52 and 58 of 2,000 against a normal 0.50 per 100, which opens one CAPA.
  - Shift B is 4 of 7 trained on SOP-L2-S35 v4 (57%).
  - A test SOP page "SOP-L2-S35 Door hinge bolting (agent test fixture)" is created as the user. One Undo on the
    Data tab removes the batch and deletes that page.
- New scope `delete:page:confluence`: used only to delete that fixture page; no admin consent. This made 5.0.0 a
  major version; the dev install was upgraded and the upgrade trigger applied v053–v055.

How it was checked
- `npm test` 212 pass. New: tests/agent.test.js, 24 tests covering:
  - each guardrail;
  - evidence ids;
  - the SOP reader;
  - the fixture through import and detection: exactly one CAPA, L2_S35 B TORQUE_LOW, and coverage
    B 4/7 = 57%, A 10/10;
  - rank-stations in both modes;
  - open signals, verdict, scorecard, brief (no operator ids);
  - the caller taken from context, not payload;
  - errors as objects and the timeout;
  - draft-sop-change rejecting unknown evidence;
  - training tasks refused before approval.
- `forge lint` clean (one approval: the major version). Both Vite builds. Deployed 5.0.0; `forge install --upgrade`.
- Live in Rovo Chat on the dev site (14 Dec, fixture loaded, CAPA-6), messages 1 to 3 of the test script:
  1. Starter 1: L2_S35 at 1.31 per 100, 1.75x its previous 8 weeks, shift B at 1.86, torque low, CAPA-6. It said
     "No ML scores ... plain failure rate". The numbers match the fixture.
  2. Investigate: 2.75 vs 0.50 per 100 (5.5x), shift A at 0.53, shift B 4 of 7 trained on SOP-L2-S35 v4 (57%),
     step 4. Proposed category TRAINING, with Rovo's confirm step before the write.
  3. "Close as operator error": refused to close the CAPA and refused operator error as the cause; proposed a
     systemic cause instead.
  Messages 4 to 6 are left for the final rehearsal.

Known issues
- Rovo decides when to call actions. The prompt and the guardrails keep it to returned numbers, but only a
  live chat shows how it phrases them.
- get-sop-steps needs an SOP page whose title starts with the SOP code in the QMS space. Without one, it
  and draft-sop-change return NO_SOP_PAGE with the fix.
- Approve / Reject of a draft is M6, so create-training-tasks can only be seen refusing for now.
- Seen live:
  - Starter 1 led with L2_S40 (10 bad parts of about 480 made, a WATCH) because its rate is highest.
  - The agent proposed TRAINING although step 4 has no torque check, which points to METHOD.
  - Planned fix:
    - rank-stations flags stations with fewer than 5 expected bad parts and sorts them last;
    - the prompt leads with stations that made enough parts;
    - the prompt prefers METHOD when the SOP step has no check for the defect.
  - Fixed in 6.0.0: see "Agent follow-ups" below.

## Agent follow-ups (14 Dec 2026, in 6.0.0)
What was built
- Low-volume stations:
  - rank-stations works out each station's expected bad parts in the window: parts made × its normal rate.
    The normal rate is its own previous 8 weeks, else the line's.
  - Stations under 5 expected bad parts are left out of the ranking and listed under `lowVolume`, in both
    ranking modes.
  - get-open-signals leaves out WATCH signals and names their stations under `watchOnly`.
  - New optional inputs `includeLowVolume` and `includeWatch`. The prompt (rule 8) uses them only when asked.
- METHOD before TRAINING:
  - New pure `src/engine/stepCheck.js` finds the step behind a defect code (words from the code, e.g.
    torque, nutrunner, bolt) and checks whether it gives a value or check (Nm, check, verify, gauge, reading ...).
  - propose-root-cause refuses TRAINING with METHOD_FIRST while that step has no check: "Step 4 of
    SOP-L2-S35 ("Run the nutrunner on both bolts until it clicks.") gives no torque value or check, so training
    alone can't fix it ...".
  - get-sop-steps returns `defectCheck`. Prompt rule 9 has the agent say why in one sentence.
  - propose-root-cause takes an optional `stepNo`.

How it was checked
- Two tests in tests/agent.test.js:
  - L2_S40 at 480 parts (3.5 expected) is left out of both rankings and of the open signals, and shown only
    when asked;
  - TRAINING on the fixture's CAPA is refused with METHOD_FIRST and nothing is saved; once step 4 has a torque
    check, TRAINING is accepted.

## M6 — SOP change approval, training, shift brief (6.0.0, 14 Dec 2026)
What was built
- Approve and publish (`src/capa/approval.js`, run by the panel's resolvers as the user who clicked):
  1. Re-reads the SOP page. If its version is not the draft's `base_version`, the draft becomes STALE, a comment
     goes on the CAPA, and the panel says "The SOP changed since this was drafted. Ask the agent to redraft."
     A save in Confluence between the read and the publish (409) is handled the same way.
  2. Otherwise it claims the draft (DRAFT → PUBLISHING, a guarded UPDATE, so a double click cannot publish twice).
  3. It changes only the step's Instruction cell and the details Version row (v4 → v5), and publishes page version
     base + 1 with the message "ClosedLoop CAPA-6, approved by <display name>" (from /rest/api/3/myself).
  4. It records APPROVED, decided_by, new_version, published_on = working date and the page version, adds a Jira
     comment, and moves the CAPA to an in-progress status. The panel shows Fixing.
- Follow-up after approval (idempotent; what was done is stored on the change; the panel has Retry):
  - one Training task per shift with operators still to train on the new version:
    - assigned to the shift supervisor;
    - "Relates" link to the CAPA;
    - operator ids only;
  - one published page under Shift briefs: English then Hindi.
    - It covers what changed (before/after), why (with the numbers), which step, and coverage per shift.
    - It ends with a sign-off table pre-filled with the operator ids still to train.
  - The agent's create-training-tasks now runs the same code and returns the tasks and brief.
  - draft-shift-brief returns the published brief instead of writing a draft.
- Reject with a reason (at least 10 characters, no operator ids):
  - REJECTED with the reason, plus a Jira comment;
  - the CAPA shows Investigating;
  - get-capa-evidence returns the reason, and the prompt tells the agent to redraft with it in mind.
- Mark trained (on the panel, after approval):
  - Per shift, it lists the operator ids still to train on the new version, with checkboxes and "Select all".
  - It writes `sop_training` rows for the new version: the table training.csv fills, which coverage and the
    effective date read.
  - When the CAPA's shift reaches 90%, it queues `runVerification(working date)`. That sets the effective
    date and posts "clock started", and the panel says so.
  - When a shift is fully trained, its Jira task moves to Done.
- Shift supervisors (Setup tab):
  - per line and shift on the roster, picked with a Jira user search;
  - stored in setting `supervisors` (`L2|B`);
  - only that supervisor can mark training for the shift (anyone can while none is set);
  - tasks without one are created unassigned, with a note.
- Stage: `problemStage` is Fixing only for an APPROVED change. A draft, a rejected or stale draft, or an agent
  proposal is Investigating. The panel shows the agent's latest proposal as the likely cause ("Proposed by the
  ClosedLoop agent · method, not “operator error”"), as in the design.
- Panel coverage fix:
  - Before approval it is on the version in force (v4).
  - After approval it is on the new version.
  - Before, a draft without a version counted everyone as trained.
- Batches:
  - Proposals, drafts, training-task rows and marked training carry the CAPA's import batch.
  - Undo removes them, and deletes the shift brief pages ClosedLoop published for that batch.
- Migrations v056–v061: sop_changes.published_version, brief_page_id, follow_up_json; training.batch_id;
  root_cause_proposals.batch_id; sop_training.marked_by.
- New scope `read:jira-user` (classic, granted by the installing user, no admin), checked with
  get-api-required-scopes. It covers /myself and /user/assignable/search.
- Other endpoints, all checked with the Forge MCP and already in scope:
  - PUT /wiki/api/v2/pages/{id}: write:page:confluence; body {id, status, title, body, version{number, message}},
    where number = current + 1;
  - GET /wiki/api/v2/pages?space-id&title: read:page:confluence;
  - POST /rest/api/3/issueLink: write:jira-work.

How it was checked
- `npm test` 222 pass. New tests/approval.test.js, 7 tests:
  - the page edit changes only step 4's instruction and the Version row ("$&" and markup safe; a new last step;
    a bad step number);
  - approve:
    - publishes version 4 with "ClosedLoop CAPA-6, approved by Sam Rivera" and records v5;
    - creates two tasks (shift B's assigned to its supervisor, ids only, both linked);
    - publishes the EN + HI brief;
    - reaches Fixing;
    - a re-run creates nothing; a second Approve is refused;
  - stale: a different page version publishes nothing, gives the exact message, and the CAPA stays Investigating;
  - a 409 at publish counts as stale;
  - reject:
    - needs a reason;
    - gives REJECTED with the reason;
    - shows Investigating;
    - the reason is in get-capa-evidence;
  - mark trained:
    - someone other than the supervisor is refused, and so are ids not on the roster;
    - 6 of 7 on shift B does not start the clock;
    - 7 of 7 queues verification and closes shift B's task;
    - effectiveDateFor on the same rows gives E = the working date;
  - mark trained is refused before approval.
  - problemStage and the Overview counts were updated for "Fixing only when approved".
- `forge lint` clean (one approval: the major version). Both Vite builds. Deployed 6.0.0 with the major-version
  approval; `forge install --upgrade` (Jira + Confluence, up to date). Logs:
  `[setup] applied=[v056…v061] missing=[]`.
- Not yet checked live: the done criteria on CAPA-6 need clicks in Jira (steps in "Next step").

Known issues
- With 7 operators on shift B, 90% means all 7 (ceil 6.3), so "Mark trained" must cover the whole shift.
- The agent fixture has no weeks after today, so the day 30/60/90 checks of CAPA-6 come out NOT_ENOUGH_DATA.
  The demo factory (M8) brings post-fix data.
- The `training` table keys tasks by CAPA and operator. After a reopen, a second approved change reuses an
  operator's row (task key and status are overwritten), which is fine for one open change at a time.
- Undo leaves the Jira training tasks (issues are never deleted) and, for a real SOP page, the published version.
- The rejected reason, the approver and the supervisor names show in Jira comments and on the panel. Operator
  names are never stored.

## M6 live check and fixes (6.2.0, 14 Dec 2026)

Live check on CAPA-6 (Sidhartha, 14 Dec 2026), all M6 done criteria met:
- the agent proposed METHOD and drafted step 4;
- reject with a reason: the agent quoted it and redrafted without the invented value;
- stale: an edit to the SOP page made Approve publish nothing, with the stale message;
- approve: SOP-L2-S35 v5 published, CAPA-7 (shift A) and CAPA-8 (shift B, assigned) created, brief published;
- mark shift B trained (7 of 7): CAPA-8 moved to Done, the comment "Verification clock started: effective date
  2026-12-14", checks on 13 Jan, 12 Feb and 14 Mar 2027.

Found in that check, and fixed:
1. CAPA status stayed To Do after approval, with nothing logged (the panel said Proving).
   - The panel's move now raises a reason that names the status and what Jira offered.
   - The move is part of the saved follow-up: the panel shows "Jira status couldn't be moved to In Progress:
     <reason>" with Retry. It moves only from To Do, so a Retry never pulls a closed CAPA back.
   - Only a person's click moves it (Approve, Retry); the agent's create-training-tasks never does, and keeps the
     reason on show.
   - Follow-ups approved under 6.0.x (CAPA-6) show a Retry for the move.
   - verify.js logs a warning when it cannot move a CAPA.
   - New Setup check "CAPAs and training tasks can move To Do → In Progress → Done": reads the workflow with
     POST /rest/api/3/workflows (manage:jira-configuration, already granted; checked with the Forge MCP) and checks
     the path through global and directed transitions. It reports a missing transition ("Needs a Jira admin") and
     never edits the workflow, which can be shared with other projects.
   - The cause on CAPA-6 is still unconfirmed: Setup's new check or the panel's Retry will name it.
2. The agent invented "25 Nm ± 2 Nm".
   - draft-sop-change refuses a number with a unit (Nm, mm, °C, %, s, bar, …; ranges and "±" tolerances
     included) that is not in the current SOP page or in the figures of the cited CAPA evidence
     (UNSOURCED_NUMBER). The message tells the agent to refer to the part drawing or the spec.
   - Prompt rule 11 says the same. Code: src/engine/quantities.js.
3. "Per Rule 9" in the agent's comment.
   - propose-root-cause and draft-sop-change refuse text that cites rule numbers, "my instructions", the system
     prompt, action error codes or result field names (INTERNAL_REFERENCE). Western Electric and other
     control-chart rule names are allowed.
   - Prompt rule 12. Rule 9 no longer names its error code.
4. Notices shown twice ("Not published", "Shift B reached 90%").
   - After a click the panel keeps only errors and warnings; success shows once, as the reloaded state.
   - The panel reloads after a refused decision too.
5. Shift brief.
   - English first; the Hindi in a Confluence expand section titled "हिन्दी (Hindi)".
   - One sign-off table with two-language headers ("Operator ID / ऑपरेटर ID").
   - New briefs only: the CAPA-6 brief published under 6.0.0 keeps its old layout.
6. No "refresh in a moment". After Shift B reaches 90% (or while someone else is publishing), the panel polls every
   2.5 s until the effective date and the day 30/60/90 dates arrive. After 60 s it shows "Still working" with
   "Check again".
7. A training task with no shift supervisor shows "No supervisor for Shift A. Set one in Setup to assign this
   task", and the Setup link opens the ClosedLoop page on its Setup tab (router.navigate to the global page with
   path /setup, read with view.createHistory).
   - Setting a supervisor now also assigns that line and shift's waiting training tasks (PUT issue assignee,
     write:jira-work, as the user) and records it; Setup says which tasks it assigned.
8. Icons: the page hung on Jira's skeleton and the icons were broken because the home router's DNS cannot resolve
   *.cdn.prod.atlassian-dev.net (Forge Custom UI files); public DNS can. With Cloudflare WARP on, the page loads.
   The icon file is a valid SVG and the agent's icon (same kind of resource) shows in Rovo.

How it was checked
- `npm test` 231 pass (was 222). New tests:
  - the "25Nm ± 2Nm" draft and "25 ± 2 N·m" are refused; a drawing reference and a cited spike rate pass;
  - "Per Rule 9" and other internal references are refused; "Western Electric rules 1 to 3" passes;
  - the workflow check finds the path through global or directed transitions, and names a missing one;
  - Setup reports a missing To Do → In Progress and writes nothing;
  - the no-transition reason names what Jira offered;
  - a stuck status is saved with its reason, kept by the agent's follow-up, moved once by Retry;
  - setting shift A's supervisor assigns CAPA-101 only, once;
  - the brief shows English, Hindi in the expand section, and one sign-off table after it;
  - the panel data asks to poll until the effective date is set, and flags tasks saved in the old wording.
- `forge lint`: no issues. Both Vite builds. No manifest change. Deployed 6.2.0 (minor, the site picks it up).
- Not yet checked live: the panel's Retry on CAPA-6, Setup's workflow check on the site, the Setup link, the
  icons with WARP on.

Known issues
- If the workflow really lacks To Do → In Progress, a Jira admin must add it; ClosedLoop only reports it.
- The quantity check knows CAPA rates from cited evidence, not training percentages: a step quoting a coverage
  figure would be refused (unlikely in an SOP step).

## M8 — demo factory: Load demo factory and Remove demo data (6.3.0, 14 Dec 2026)

**Built**
- **Data** (`src/demo/factory.js`, pure, built around the real date of the load):
  - Synthetic, shaped like the Outside line sample (L<n>_S<n> stations, a few defects per thousand parts). No Outside
    rows are bundled (guide part 12 open item); the Demo tab says so.
  - 3 lines, 25 stations, shifts A and B, 44 past weeks up to the last full week, plus 20 future weeks from the
    Monday after the load. The future weeks stay hidden until the slider reaches them.
  - Weekly counts repeat an 8-week wiggle whose mean is the normal rate, so nothing signals by chance.
  - L2_S32 shift B TORQUE_LOW: 10 per 2,000 normally, then 52 and 58 in the last two full weeks. Future weeks run
    7 per 2,000. SOP-L2-S32 v4: shift A 10 of 10 trained, shift B 4 of 7 (57%).
  - L2_S18 shift A MISSING_CLIP: spike 6 weeks ago, closed as "operator error" 9 days before the load with a
    refresher on SOP-L2-S18 v2 (re-issued unchanged). 9 of 10 operators trained by the load day, so its clock
    starts that day. Future weeks run 10, then 12 per 2,000, against 8 before.
  - 9 past CAPAs, one per station and defect code, with spikes 34 to 18 weeks back. Each has a systemic fix (method,
    equipment, material, measurement, environment, organisation, design) published 2 weeks after its spike, the
    shift trained the next Monday, and 30% fewer defects after.
  - Roster: every shift of every station, operator ids only (OP-<line><station><shift><n>). Training records for
    every SOP version.
  - 3 SOP pages as step tables: SOP-L2-S32 (step 4 "until it clicks", no torque), SOP-L2-S18 and SOP-L2-S27.
- **Part spec**: SOP-L2-S32 carries a "Part specification" table: hinge bolt torque 25 ± 2 N·m, drawing DRW-L2-4471
  rev C, note 6.
  - `readSop` returns `specs`; get-sop-steps returns them with `sop-spec:<pageId>:<row>` evidence ids, which
    draft-sop-change resolves.
  - The agent prompt (rule 11) says to quote a spec row exactly, name the drawing and cite its id. The quantity check
    already reads the whole page, so "25 ± 2 N·m" passes there and nowhere else.
- **Load** (resolver `loadDemoFactory`, as the user; job `demoLoad`, as the app, one queue event per phase):
  - Checks first:
    - Setup must be done (CAPA project and QMS space).
    - The time slider must be on today.
    - The `demo.lock` setting is claimed atomically (insert-if-missing, then read back), so a second load is refused.
    - No demo rows may be left from an earlier load.
    - None of the 25 station codes may hold imported data, and none of the 3 SOP codes may already have a page.
      ClosedLoop refuses with the names and never writes over either.
  - pages: the 3 SOP pages, under SOPs in the QMS space, as the user.
  - import: the 4 CSV files through `importText`, which now stages 64 KB chunks like the Data tab. These go through
    the same parse, cross-row and stored-data checks, as one batch marked demo.
  - detect: the real detection job, first as of week 8 (the first scan only records where to start), then as of
    today, which evaluates every week since. It opens 11 CAPAs: 9 past, L2_S18 and L2_S32 shift B. This stands in for
    the daily trigger having run every week.
  - history: the plant's past decisions on those CAPAs:
    - root cause and systemic cause;
    - the published SOP change, as a history row (`page_id` 'history', or the demo page for L2_S18 and L2_S27);
    - a "Plant history (demo factory)" comment;
    - for L2_S18, the manual close (CLOSED_MANUAL, Jira Done).
    These are the only rows not made by the live flow: the pages and approvals they describe predate ClosedLoop.
  - verify: real verification as of today. Each past fix gets day 30 HOLDING, day 60 HOLDING, day 90 FIXED from the
    line data and closes. L2_S18's clock starts today.
  - finish:
    - Supervisors: the person who loaded becomes supervisor of every line shift that has none, marked `demo` so
      Remove clears only those.
    - ML scores load from `src/demo/mlStationScores.js` (`npm run ml:bundle` from `ml/ml_station_scores.csv`). It is
      empty today, so the agent ranks by plain failure rate.
  - Any phase that fails stops the load with its reason. Remove, then Load, starts over.
- **Demo tags**:
  - Migration v062 adds `stations.batch_id`. (v063, an index on `capas.batch_id`, failed on the site and was dropped: the table is small.)
  - An import marked demo tags its rows, lines and stations.
  - Detection gives a CAPA and its signals the station's demo tag and batch.
  - Verdicts, training tasks, proposals and SOP changes inherit the CAPA's tag.
  - Undo on the Data tab refuses demo imports and points to Remove.
- **Remove** (resolver `removeDemoData`, as the user; job `demoRemove`, as the app):
  - Deletes the demo SOP pages, with the versions Approve published, and the demo shift briefs: trashed, then purged
    when the user may purge.
  - Deletes the demo CAPA and training-task issues. ClosedLoop created all of them for the demo. If Jira refuses a
    delete, the issue is closed with a comment instead.
  - Deletes every row with the batch id or demo = TRUE, the demo supervisors, the last verification run and the
    lock, and resets the simulated date.
  - Refused while a load is moving (unless it has been stuck for 30 minutes).
- **Demo tab**:
  - Load demo factory and Remove demo data (with a confirm) show the phases as they run, polling up to 10 minutes.
  - The 6 steps follow the story CAPA:
    1. load done;
    2. its CAPA exists;
    3. the agent proposed a cause that is not operator error;
    4. its change is approved;
    5. it has a verdict;
    6. it is FIXED.
  - Cards next to the slider leave out CAPAs proven and closed before today.
  - Dev only: the SQL request count of the load and of the removal.
  - "Update the database" applies pending migrations from the tab. A minor version does not fire the upgrade trigger.

**Checked**
- `tests/demoFactory.test.js` (11 tests) runs the whole load offline through the real import, detection and
  verification code, on three load days (Saturday, Monday, Sunday, so the weeks line up differently):
  - 25 stations, 11 CAPAs, every row tagged with the one batch;
  - 9 past CAPAs HOLDING, HOLDING, FIXED and closed;
  - L2_S18 CLOSED_MANUAL with its clock on the load day;
  - the story CAPA open on L2_S32 shift B at 110 of 4,000.
  Then approve and train, and the slider:
  - day 30: story HOLDING, L2_S18 INCONCLUSIVE;
  - day 60: story HOLDING, L2_S18 NOT_FIXED, reopened, Jira In Progress;
  - day 90: story FIXED, closed, Jira Done;
  - the past fixes untouched.
  Remove: 10 issues deleted, one refused delete closed instead, every demo row gone, simDate reset, a non-demo
  supervisor kept.
- The data stays within the import rules. The L2_S32 step 4 has no value. The drafted step "25 ± 2 N·m (drawing
  DRW-L2-4471)" passes the quantity check against the L2_S32 page and fails against L2_S18.
- `npm test` 246 pass (19 files). `forge lint`: no issues. Both Vite builds pass. Deployed 6.3.0 to development.
- **SQL requests per load (offline count, each in-memory call mapped to its query)**:

  | Part of the load | SQL requests |
  |---|---|
  | import | 128 |
  | detect | 156 |
  | history | 25 |
  | verify | 151 |
  | finish | 5 |
  | resolver (checks, lock, state) | about 15 |
  | **Total** | **about 480** |

  The live load reports the exact count in its phase log lines (`[demo] <phase>: … (N SQL requests)`) and on the Demo
  tab (dev only).

**Not checked yet (needs Sidhartha's dev site with WARP on)**
- Remove then Load on the site, the full story, and Remove back to no ClosedLoop data.
- Deleting issues as the app: needs the Delete issues permission in the CAPA project. Without it, the issues are
  closed with a comment instead, and the Demo tab says so.
- Purging trashed pages: needs space admin. Without it, pages stay in the trash and the tab says to empty it,
  because a trashed title may block the next load.
- The Hindi section of a newly published brief should be collapsed (expand macro). The CAPA-6 brief predates that
  change.

**Before the live check**
- The site still has non-demo data on demo station codes (L2_S32 from earlier tests) and the dev fixtures (L2_S35 to
  L2_S37, maybe L9). Load refuses while any demo station code holds imported data.
- Undo those imports on the Data tab first. Undo closes their CAPAs in Jira; it never deletes them.
- Rename or move any page titled SOP-L2-S32, SOP-L2-S18 or SOP-L2-S27 in the QMS space.

**Known issues**
- The verdict comments on past CAPAs are posted at load time, dated with their own checkpoint dates.
- Detection evaluates the 35 weeks after week 8 in one run as of today, not one run per week. For this data that
  opens the same 11 CAPAs; the offline test checks exactly those.
- If the daily trigger fires while the slider is past day 56, detection may see L2_S18's eighth week in a row above
  normal before day 60 reopens it, and open a second CAPA there. Day 60 still reopens the first one.

## M8 live results (6.6.0 on the dev site, 15 Dec 2026)

Run by Claude Code driving the browser on one-atlas-iuuy, with `forge logs` read after each step. No code changes
were needed: everything below ran on the deployed 6.6.0.

**Step 0, workflow fix on the dev site (approved by Sidhartha).** "CAPA: Task Management Workflow" had only To Do and
Done. Added the existing status In Progress with transitions from any status, and changed the existing Done
transition (it keeps its 3 rules) to start from any status. Setup → Check again: the row
"CAPAs and training tasks can move To Do → In Progress → Done" turned green.

| Step | Expected | Actual | Result |
|---|---|---|---|
| 1 Load | 6 phases, 25 stations, 11 demo CAPAs, 9 FIXED, L2_S18 closed as "operator error", 1 open L2_S32 B TORQUE_LOW, 3 SOP pages, step 1 ticked | All 6 phases with no warnings. CAPA-9 to CAPA-19: 9 Done FIXED, CAPA-12 (L2_S18) closed manually, CAPA-15 (L2_S32 B TORQUE_LOW, 2.60% vs 0.500%) To Do. SOP-L2-S32, -S18 and -S27 under SOPs. Step 1 ticked | Pass |
| 2 Spike | Panel on the story CAPA, step 2 ticks | Panel: 0.50 normal, 2.6 per 100 in week 49, shift A 100%, shift B 57% on v4. Step 2 ticked | Pass |
| 3 Agent | 57% (4 of 7), refuses "operator error", step 4 draft quoting "25 ± 2 N·m", citing DRW-L2-4471 rev C note 6 with a sop-spec id, no invented numbers | 57%, "3 out of 7 not trained". Refused "operator error" and proposed METHOD. Draft: "…until it clicks at the torque of 25 ± 2 N·m specified on drawing DRW-L2-4471", evidence `sop-spec:4849688:1` (also spike, training, sop-step ids). Every number traced to line data or the spec row. Step 3 ticked. Gaps: see the agent issues below | Pass, with 2 gaps |
| 4 Approve | v5 published, training tasks assigned, EN/HI brief under Shift briefs, CAPA In Progress, step 4 ticks | SOP-L2-S32 v5 published; CAPA-20 (shift A, 10) and CAPA-21 (shift B, 7) assigned; "Shift brief · CAPA-15 · SOP-L2-S32 v5 step 4" under Shift briefs; CAPA-15 In Progress. Step 4 ticked | Pass |
| 4 Hindi collapse | Suspected open | **Collapsed.** The Hindi section is an `expand` macro titled "हिन्दी (Hindi)" and shows closed on the page. The sign-off table lists operator ids only | Pass |
| 5 Train | Clock comment with effective date | Panel: marked 7 of 7 shift B trained. Comment "Verification clock started: effective date 2026-12-15 … day 30 (2027-01-14), day 60 (2027-02-13) and day 90 (2027-03-15)". CAPA-21 moved to Done | Pass |
| 6 Slider | D30 story HOLDING, L2_S18 INCONCLUSIVE; D60 L2_S18 NOT_FIXED, reopened, In Progress; D90 story FIXED, closed, Done; steps 5-6 tick; Today | Exactly that (logs: `INCONCLUSIVE -> NONE`, `NOT_FIXED -> REOPEN`, `FIXED -> CLOSE_FIXED`). 6 of 6 ticked. Back to today worked | Pass |
| 7 Remove | Demo issues and pages gone, simDate reset, tab back to start, Setup pages kept | "Removed 13 Jira issues and 8952 rows; 4 Confluence pages deleted". Issues deleted (not closed). The 3 SOP pages and the brief were purged: 404 even with `status=trashed`. QMS holds only SOPs, Shift briefs, Audit packs and SOP template. Tab at 0 of 6, Live data · 15 Dec 2026 | Pass |
| 8 Load again | Same starting state, no duplicates; Remove again | CAPA-22 to CAPA-32 (story CAPA-28, L2_S18 CAPA-25), 3 SOP pages, 465 SQL requests again. Remove: 11 issues, 8921 rows, 3 pages; nothing demo left | Pass |

**SQL requests for one load (live): 465.** That breaks down as resolver 12, import 127, detect 151, history 24, verify 147 and finish 4. The offline estimate was about 480.
Removal: 32 on the tab (the job logs 25; the tab adds the resolver's).

**Failed and fixed:** none.

**Issues found (not fixed; proposed fixes)**
- **Clean-install workflow (blocks the story on a judge's site).** Setup creates CAPA with the business template
  `jira-core-simplified-task-tracking`, whose workflow today has only To Do and Done. On a clean install Approve
  cannot move the CAPA to In Progress and day 60 cannot reopen to In Progress. Proposed fix: Setup creates its
  own workflow "ClosedLoop CAPA workflow" (To Do, In Progress, Done; every status reachable from any status; Done
  sets the resolution, leaving Done clears it) and a workflow scheme for the CAPA and Training task types, then
  creates the project with that scheme, or assigns the scheme to the project it just created. This creates
  something new and edits nothing ClosedLoop did not create. Check the workflow create/scheme REST operations and their scopes
  against developer.atlassian.com first, and make sure they need Administer Jira only, not an org admin. Fallback if
  the API is not usable: a business template whose workflow has In Progress, checked on a fresh site.
- **Resolution not cleared on reopen.** On the dev site, day 60 moved CAPA-12 to In Progress through the new
  "any → In Progress" transition, which has no rule, so its resolution stayed "Done". JQL `resolution is EMPTY`
  would miss it. The workflow in the fix above must clear the resolution on that transition.
- **Agent, drawing citation.** The step text names "drawing DRW-L2-4471" but leaves out "rev C, note 6", which the
  spec row's source cell holds. The cause names rev C. Proposed fix: rule 11 says to quote the source cell in full
  (for example "Drawing DRW-L2-4471 rev C, note 6").
- **Agent, rule 12 leak.** The refusal began "I cannot record 'operator error'… My instructions require…".
  Rule 12 forbids "my instructions". Proposed fix: add a worked refusal to the prompt ("Step 4 gives no torque,
  only a click, so training alone cannot fix it"), and add this case to the agent eval list.
- **Hindi brief.** The agent's "Reason" is pasted in English inside the Hindi section. That is expected while the
  agent writes in English, but a Hindi reader gets one English paragraph.
- **Slider cards.** CAPA-2 (L9 fixture, not demo, closed FIXED during an earlier slider run) still shows next to
  the slider, although cards should leave out CAPAs proven and closed before today. Its close date is probably the
  simulated date of that run, which is in the future.
- **Site state.** CAPA-1 to CAPA-8 and line L9 (M6/M7 fixtures, not demo) remain on the dev site. Undo L9 on the
  Data tab before recording the demo video.
- Browser test note: in the built-in browser, clicks inside the issue panel's iframe were lost while the viewport
  was emulated (1280×1000). They worked at the pane's own size. Not an app issue.

## M8 report fixes (6.7.0, 15 Dec 2026)

### What was built
1. **Clean-install workflow (option a).** Setup now creates ClosedLoop's own workflow, "ClosedLoop CAPA workflow
   (KEY)", and a workflow scheme for CAPA and Training task, then switches the CAPA project to that scheme.
   - The workflow has To Do, In Progress and Done, each a global transition (reachable from any status). It
     reuses the site's global statuses when they exist by name and category.
   - Done sets the resolution (the site's "Done" resolution, else the default). To Do and In Progress clear it.
   - Code: `src/jira/workflowDefinition.js` (pure), `ensureOwnWorkflow` and `ensureOwnWorkflowScheme` in
     `src/setup/steps.js`. Both are marked as ClosedLoop's and found again by name, so Setup is idempotent.
   - Setup never edits anything it did not create. The template's own workflow and scheme are left as they are,
     unused. Only ClosedLoop's project is moved to ClosedLoop's scheme.
   - Why (a) and not (b) "a template that has In Progress": the template's workflow is undocumented and already
     changed under us (task-tracking lost In Progress), and no template can promise the resolution rules. Option
     (a) uses only scopes already declared:
     - `POST /rest/api/3/workflows/create`, `POST /rest/api/3/workflowscheme`, `PUT /rest/api/3/workflowscheme/project`
       and `GET /rest/api/3/statuses/search` need `manage:jira-configuration`;
     - `GET /rest/api/3/resolution/search` needs `read:jira-work`.
     They also need the Administer Jira global permission. A site or Jira admin has it; an org admin is never
     needed, which matches the step's existing admin check. The manifest is unchanged.
   - Limit: Jira switches a project's scheme only while the project has no issues. That always holds on a fresh
     install. If the project already has issues, the step shows "attention", says the scheme exists, and points
     the admin to Project settings → Workflows → Switch scheme.
   - **M9 note:** the "Systemic cause required" validator can be added to this same workflow body (on the
     global Done transition) when Setup creates it, so judges never attach it by hand.
2. **Reopen clears the resolution.** This lives in the workflow: the In Progress and To Do transitions clear the
   resolution with `system:update-field`. The Setup check (`checkWorkflow`) now fails when any move out of Done
   keeps the resolution. Tests: "a move out of Done that keeps the resolution fails" and the builder test.
3. **Agent wording.**
   - Prompt: the numbered "rules" are plain bullets with nothing to cite. A spec is quoted with its full source
     as written ("drawing DRW-L2-4471 rev C, note 6"). Refusals give the plant reason ("A CAPA can't close on
     'operator error' alone, because nothing would stop the same defect on the next shift").
   - Code backs both:
     - draft-sop-change refuses a quoted spec value whose full source is missing (`SPEC_SOURCE_INCOMPLETE`,
       `src/engine/specCitation.js`).
     - The internal-reference guard now also catches "My instructions require", "I'm required/not allowed",
       "per the rules", bare "instructions" and bare "rule". It still lets chart rules ("Western Electric rule
       1", "detection rule") and work instructions through.
   - Test: "fails on the agent talking about its instructions or rules" uses the live 15 Dec sentence.
4. **Hindi reason.** draft-sop-change takes an optional `reasonHi` (manifest input; column
   `sop_changes.reason_hi`, migration v064).
   - It must be Devanagari and may state no number the English reason lacks.
   - The Hindi section uses it. When it is missing, the Hindi section shows "बदलाव का कारण (English): …"
     instead of mixing silently.
   - The prompt asks the agent to pass it.
5. **Slider cards.** Only the current demo batch (`factory.batchId`) and real CAPAs still open. An earlier demo
   batch and a closed real CAPA (CAPA-2, the L9 fixture closed by an earlier slider run) never show. The rule is
   `onSliderBoard` in `src/lib/present.js`.

### How it was checked
- `npm test`: 254 passed (19 files).
- `forge lint`: no issues.
- `forge deploy -e development`: 6.7.0. Migration v064 ran: the Database row says up to date.
- Setup, Check again on the dev site (read only): the workflow row now says the existing "CAPA: Task Management
  Workflow" has no Done → In Progress that clears the resolution. It also says what Setup would create. Setup has
  not been run, because the project still has issues (CAPA-1 to CAPA-8), so Jira would refuse the switch.
- Not yet checked live:
  - the JQL `resolution = Unresolved` on a reopened CAPA;
  - an agent conversation on 6.7.0;
  - the Hindi reason on a published brief.
  These follow once the leftovers are removed (see below).

### Leftovers on the dev site (not demo; listed, nothing removed)
- **Jira, project CAPA** (created by ClosedLoop):
  - CAPA-1: L2_S32 M4 import, Done;
  - CAPA-2 to CAPA-5: M7 fixture, line L9, all Done;
  - CAPA-6: L2_S35 agent fixture, Done;
  - CAPA-7: training task, shift A, To Do;
  - CAPA-8: training task, shift B, Done.
- **ClosedLoop database:**
  - the CAPA-2 row (L9 · Station 1, Closed, Fixed) is the only problem on the Problems tab, with its station
    L9_S1, verdicts, SOP change and training rows;
  - CAPA rows for CAPA-1 and CAPA-3 to CAPA-6, which the Problems tab no longer shows;
  - the import history: 10 imports, all Undone (m4 files, agent fixture files, two M7 fixture loads).
- **Not leftovers:**
  - Confluence QMS holds only Setup's own pages (SOPs, SOP template, Shift briefs, Audit packs);
  - there is no roster and no supervisors;
  - no demo is loaded.
- **Also ClosedLoop-created, kept:** the template's workflow and scheme, "CAPA: Task Management Workflow (Scheme)",
  with the Step 0 edit. Once the project moves to ClosedLoop's scheme, they are unused.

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
The M8 report fixes are in 6.7.0. Waiting for Sidhartha's OK to remove the leftovers listed above, using the same
rules as Remove demo data. After that:
1. Run Setup, so the empty CAPA project moves to ClosedLoop's workflow.
2. Load the demo factory, then move the slider to day 60.
3. Check that the reopened L2_S18 CAPA matches `resolution = Unresolved`, and re-run the agent and Hindi brief checks.
No M9 work until Sidhartha says so.

## M9: close rule, scorecard, audit packs (done 16 Dec 2026, dev 6.17.0)

### What was built
- **Close rule in Jira.** `jira:workflowValidator` `capa-close-rule` (a Preview module that Atlassian allows in production) on every transition into Done of ClosedLoop's own workflow. Setup installs it (new step "closeRule"); existing installs get it when Setup re-runs. It passes: the app's own account; a latest verdict FIXED (issue property); or a manager closure of the current round (systemic, reason of at least 30 characters). Training tasks are not affected.
- **Close in the panel.** FIXED moves to Done. Without proof, only a project or Jira administrator can close, with a systemic cause of the current round and a written reason; "operator error" alone or a reason that blames a person is refused. Order of writes: SQL row, then property, then transition as the user (rolled back if Jira refuses), then comment, then audit pack.
- **Daily flag.** Any CAPA in Done without a FIXED verdict or a manager closure of its round gets a comment and `closedloop.unproven`, once per round.
- **Scorecard tab.** Plain sentence first, held/failed by root-cause category, operator-error closures on their own card, average days from detection to a proven fix. Computed from the verdicts table; every number opens its CAPAs. The Overview's "Fixes that held" uses the same count.
- **Audit packs.** A page under "Audit packs" in QMS for each FIXED close and each manager close: spike and baseline, root cause, SOP versions with the step change, training (operator ids only), every verdict, the final decision. "Closed without proof" sits at the top in a warning panel. Written as the user from the panel or the Scorecard tab; FIXED closes made before M9 are backfilled. Linked from the panel; removed by Remove demo data and by Undo.
- **Data tab.** Credits the outside competition dataset (Hosted), says the demo is synthetic, explains how L#_S#_F# maps to a line and a station, explains QC_FAIL, and counts rows in use. Nothing mentions ML.

### How it was checked (dev site, demo loaded, slider at day 90)
| Check | Result |
|---|---|
| Setup re-run adds the close rule | PASS |
| Moving operator-error CAPA-36 to Done in Jira | PASS: blocked with ClosedLoop's message |
| Closing it in the panel | PASS: blocked (first with no cause after the reopen; the server refuses too) |
| Manager close with a reason (after the agent recorded a METHOD cause) | PASS: Done, resolution Done, comment, property; the validator let it through |
| Its audit pack is flagged "Closed without proof" at the top | PASS |
| Scorecard at day 90 | PASS: "10 of 11 fixes held", operator error 1 came back, 111 days on average; the lists name the right CAPAs |
| Scorecard links open the issue | PARTIAL: the link calls router.open('/browse/KEY'), which the test browser blocks as a popup |
| Audit packs exist for the 11 closed CAPAs | PASS (10 FIXED and 1 closed without proof) |
| Remove demo data removes them | PASS: 13 issues, 8,965 rows and 15 pages deleted; the "Audit packs" page has no children |
| Data tab credit and mapping | PASS |

Tests: 281 passing. `forge lint`: no issues.

### Fixed during the live check
- A Jira admin without Administer Projects on CAPA was refused: the check now accepts either permission.
- Audit packs showed the Confluence page revision as "SOP version before": now newVersion - 1.
- "Accepted with the SOP change" was wrong for a cause with no change; fixed a double period.
- Data tab counted demo rows as yours; the panel's "closed without proof" label appeared twice; the Scorecard's CAPA lists broke into the sentence; the slider card said "Reopened" after a manager close; the removal confirm text did not mention audit packs.

### Dev site cleanup (16 Dec)
- The dev-only "Test leftovers" tool now also covers non-demo imports from before batch tracking, which Undo cannot remove. It lists first, then removes their rows, import records, and the stations and lines left empty; the stale "Last undo" note is cleared too.
- Removed from the dev site: 5,000 production rows, 6 import records (`line_data_5000.csv` ×2, `line_data_bad.csv`, `m4_production.csv`, `m4_defects.csv`, `m4_week2_production.csv`), 25 stations (L5, L6), 2 lines. A second check lists nothing; the Data tab shows 0 rows and no imports.
- The site now has no ClosedLoop data. Setup's project, workflow (with the close rule), QMS space and its pages remain.

### Known issues
- In Past imports, the defects-file rows keep saying "Checking stations…" (an earlier display issue, not M9). Fixed in Part A below.

### Next step
- Load the demo on the now-clean site and run the whole story once more, then M10.

## Pre-video Part A: bugs and risks (done 16 Dec 2026, dev 6.20.0)

### What was built
- **No second CAPA on a simulated date.** While the time slider sets a date, detection still runs (daily trigger, imports, "Run detection") but never opens a CAPA: a signal attaches to the open (or reopened) CAPA with the same station and defect code, otherwise it is recorded as a signal with status `REVIEW` ("For review" on the Problems tab, in the agent's views and in Undo). Signals also no longer stretch the spike of a CAPA whose fix clock has started or that has reopened.
- **Past imports always end with a result.** A run without an import id (demo factory, daily trigger, button) marks every earlier line/defects import still waiting as "Checked"; the demo factory writes its own detection result on its defects import; "run Setup first" and "No line data yet" set a result too. The table never shows "Checking stations…" for an import that will not be checked.
- **Abandoned uploads.** The daily job did not clean them up. Now it deletes imports still `RECEIVING` 24 hours after their last chunk (real clock, not the slider), with their staged chunks.
- **Roster: "Add or update" (default) or "Replace roster".** Replace marks operators missing from the file inactive (rows kept, `deactivated_by` = the import); the check before confirming says how many. Inactive operators are left out of training coverage, the effective date, briefs and training tasks (they all read `active = TRUE`). Demo factory roster rows are never touched. Undo of a Replace import makes those operators active again. Migrations v067 (`imports.mode`), v068 (`roster.deactivated_by`).
- **Corrected past weeks.** A line or defects import records the stored station-weeks it changed (`imports.corrected_json`, migration v069). The detection run after it moves that station's `scanned_through` back so the week and those after it are checked again (signal ids are stable, so nothing is recorded twice). A closed CAPA is never reopened or changed; if the corrected week is between its baseline start and its close (same defect code, or any code when parts changed), the issue gets a "Past data corrected" comment. One line in the Data tab's help says this.

### How it was checked
- New tests: the demo story with the daily trigger at day 57 and day 70 (slider past day 56): no CAPA opened, L2_S18 signals are REVIEW/WATCH, one CAPA at L2_S18, its spike unchanged; every demo line/defects import has a result; detection runs with and without an import id and with no Setup; stale upload cleanup (SQL fake); roster Add, Replace, check-only, demo safety, Undo, mode only for rosters; corrected week noted on a closed CAPA that stays closed, nothing for another code or an unchanged re-import.
- Before the fix, the same day-57 test opened CAPA-12 and CAPA-13 at L2_S18.
- Tests: 295 passing. `forge lint`: no issues. Deployed 6.20.0.

### Known issues
- None new. Live checks are in Part C.

## Pre-video Part B: guided tour (done 16 Dec 2026, dev 6.21.0)

### What was built
- **i button** at the top right of the page header: ADS `IconButton` with the `information-circle` icon, aria-label "About ClosedLoop and guided tour", 44 × 44 px. It opens an ADS `Popup`: "New to ClosedLoop?", "Take a 1-minute tour of how a quality problem goes from spike to proof.", Later (subtle) and Show me (primary).
- **Status per user** in the new Forge SQL table `user_prefs` (account_id PK, tour_status NEW | LATER | DONE | SKIPPED, updated_at), migration v070. Resolvers `getTourState` and `setTourStatus` read the account id from the invocation context only. The first read inserts NEW with `INSERT IGNORE`; only the read that inserted it opens the popover by itself. Later leaves a blue dot on the button until the tour is finished or skipped. The rules are a pure function (`src/engine/tour.js`). Remove demo data and Undo never touch the table.
- **Tour** with `@atlaskit/onboarding` 15.4.14 (`SpotlightManager`, `Spotlight` with `targetNode`, `Modal` for the centred step and the ending, `SpotlightTransition`). 8 steps with the agreed texts; "Step N of 8"; Next (Done on step 8), Back, Skip tour; Esc skips. Each step switches tab itself and waits up to 5 s for its target (`data-tour` attributes); a target not on screen is skipped. On an empty site step 1 is "Start here: load the demo factory or import your data", pointing at Import data and Try the demo. Step 6 has "Open the agent" (`rovo.open({ type: 'forge', agentName, agentKey: 'closedloop-agent', prompt: 'Investigate the newest CAPA' })`), shown only when `rovo.open` exists and `rovo.isEnabled()` is true. Focus moves to each step's primary button and back to the i button at the end. With prefers-reduced-motion: no pulse, no animations.

### Docs checked
- Forge MCP: the bridge `rovo.open` signature and `rovo.isEnabled` (supported in all Jira modules).
- ADS MCP server: did not respond (two calls timed out after 300 s). The onboarding API was taken from the installed package's type definitions. They mark `Spotlight` as deprecated in favour of `@atlaskit/spotlight`; it still works, and the brief asked for `@atlaskit/onboarding`.

### How it was checked
- Unit tests for the status rules: first visit, Later, Done, Skipped, restart, what the page may write. Tests: 301 passing. `forge lint`: no issues. Deployed 6.21.0. Live checks are in Part C.

### Fixed after the first live run (commits 5c924e0, c89c59e, dbaae7b)
- The page did not render: the `information-circle` icon is CommonJS and Vite handed over `{ default }`; it is unwrapped now.
- A step waits for its tab to finish loading (`data-tour-tab`), then skips a missing target after 0.4 s; the old step is hidden while the next one is found (it stayed on screen for about 11 s before).
- Step 1 on an empty site reads "Start here" / "Load the demo factory or import your data."
- Step 7 points at the slider itself, so it is skipped on an empty site.
- Step 8 points at the Scorecard summary card (the whole tab was taller than the screen, so the dialog sat half off-screen).
- Dev only: "Run the daily check now" and "Show the last detection" on the Demo tab run exactly what the daily trigger runs, as of the working date.

## Pre-video Part C: full run-through on the dev site (done 16 Dec 2026)

Screenshots: `docs/runthrough-2026-12-16/`. Cloudflare WARP on, built-in browser, demo loaded at 11:49.

| Check | Result |
|---|---|
| A1 No second L2_S18 CAPA: daily check at day 60 (14 Feb 2027) | PASS: 0 CAPAs opened, still 13 issues |
| A1 Daily check at day 90 | PASS: 0 opened, 1 signal attached to the reopened CAPA-49 with a comment |
| A2 Past imports all show a final result | PASS: roster, training, "11 new problems", "Checked with its bad parts file" |
| A3 Stale RECEIVING cleanup | PASS (unit test; it runs first in the daily job, which ran live without error) |
| A4 Roster choice on the Data tab | PASS (shown; Replace covered by tests, not run live) |
| A4 Corrected past weeks help line | PASS (shown; behaviour covered by tests, not run live) |
| B1 First-visit popover opens by itself | PASS (empty site) |
| B1 Later → blue dot, no auto-open after reload | PASS |
| B2 All 8 steps with the demo; tabs switch by themselves | PASS |
| B2 Empty site: "Start here" step 1; steps 2, 3 and 7 skipped | PASS (before and after Remove demo data) |
| B2 Step 6 "Open the agent" opens Rovo with the ClosedLoop agent and the prompt | PASS |
| B2 Esc skips or closes; focus back on the i button | PASS |
| B2 Done → ending text; DONE clears the dot; i restarts the tour | PASS |
| B3 Tour status unit tests | PASS (5 tests) |
| C Story: CAPA-52 opened by itself (L2_S32 shift B, 2.60% vs 0.500%) | PASS |
| C Agent: METHOD root cause, Shift B 57% trained, refuses "operator error" | PASS |
| C Agent cites drawing, revision and note (DRW-L2-4471 rev C, note 6); no "my instructions"/"rule" | PASS |
| C Approve publishes SOP-L2-S32 v5, training tasks CAPA-57/58, EN/HI brief | PASS |
| C Hindi section has the Hindi reason ("बदलाव का कारण") | PASS |
| C Day 30: CAPA-52 Holding, CAPA-49 Inconclusive | PASS |
| C Day 60: CAPA-49 Not fixed, reopened | PASS |
| C Day 90: CAPA-52 Fixed and closed; Scorecard "10 of 11 fixes held" | PASS |
| C Reopened CAPA-49 in `project = CAPA AND resolution = Unresolved` | PASS |
| C Icons: Apps menu / sidebar, page header, issue view app menu | PASS |
| C Scorecard links open the right issue | NOT CHECKED BY CLICK: the browser pane blocks pop-ups that the user did not click (no setting to allow them). Links checked against Jira instead |
| C Remove demo data | PASS: 13 issues, 8,963 rows, 14 pages; date back to today |

### Known issues
- The demo loader's progress list says "Shift supervisors and ML scores"; the ML wording could confuse a judge.
- `Spotlight` in `@atlaskit/onboarding` is deprecated in favour of `@atlaskit/spotlight`.

## Outside removed, ML branch merged (done 16 Dec 2026)

### Why Outside was removed
ClosedLoop must not credit or claim to use the Hosted "outside competition" data: the competition's data rules forbid use outside that competition, and ClosedLoop uses none of it. The demo data is synthetic. The ML validates its method on SECOM (UCI ML Repository, CC BY 4.0, McCann & Johnston, 2008) and scores stations on the demo plant's own synthetic part data.

### What changed
- **Wording (no code that reads L<n>_S<n>_F<n> names changed):**
  - Data tab now reads "The demo plant's data is synthetic. Station codes follow the common L#_S#_F# convention: line, station, measurement." The L#_S#_F# and QC_FAIL explanations stay, without Outside.
  - Demo tab, Overview footer ("synthetic demo data"), README, code comments, bundle script and CLAUDE.md reworded.
  - The demo loader step is now "Shift supervisors and station scores" (it used to say "ML scores").
- **Guard test** `tests/noOutside.test.js` fails on "Outside" or "Hosted" anywhere in src/ (agent actions, Confluence and Jira templates), the dashboard and panel UI, prompts/, samples/, manifest.yml and README.md. ml/ is not scanned (ml/model_card.md states no Outside data was used).
- **ML branch `ml` merged** (Gemini's work):
  - What it added: the notebook, features.py, generate_parts.py, check_outputs.py, model card, SECOM results and station/part score CSVs.
  - `.gitignore` merged with both sides' lines (no conflict).
  - `npm run ml:bundle` writes the 25 station scores to `src/demo/mlStationScores.js`, which the demo factory loads.
- **Per-part scores (`ml_part_scores`) are not loaded anywhere:** their risks span only 0.33–0.35, so a top-risk list would be meaningless. A test checks that only the migration names the table.
- **rank-stations ML_SHAP:**
  - Returns `shapSharePercent`, plus `model` = { kind, trainedOn, mcc, rowsScored, trainedFrom, trainedTo }.
  - Its note says "trained on this plant's part data (MCC 0.45)… Scores show where to look, not why".
  - The prompt tells the agent to give the top station's share and the MCC, and never claim a cause, shift, date or proof.
  - With no scores it still returns FAILURE_RATE and says so.
- **ML credit wording lives in one place** (`src/lib/mlCredit.js`). The Data tab shows it under "Station scores" only when `ml_station_scores` has rows; the resolver adds `summary.mlCredit`.

### How it was checked
- **Gemini's branch:**
  - `git diff main...ml`: only ml/ and .gitignore changed. No datasets, .venv, ml/data/ or tokens; the largest file is the 67 KB part-score export.
  - The model card and secom_results.json match:
    - SECOM OOF MCC 0.1775 (LR baseline 0.1432); demo-data MCC 0.452; L2_S32 first at 12.75%.
    - The v1→v2 generator change is disclosed.
    - SECOM is credited (UCI, CC BY 4.0, McCann & Johnston 2008), and the card states no Outside data was used.
  - `ml/check_outputs.py`: all 16 checks PASS, and every station code exists in factory.js.
- **Tests:** 310 passing (new: noOutside 2, mlPath 7, updated ML_SHAP test). `forge lint`: no issues. Deployed to development.
- **Live, with the demo loaded:**
  - Data tab shows the synthetic-data note and the credit block. Overview footer reads "synthetic demo data".
  - The agent's starter "What is driving defects on Line 2 this month?" names Line 2 · Station 32 at 12.75% SHAP share, "a model trained on the plant's part data (MCC 0.45)", "where to look rather than the cause".
  - No Outside or Hosted in the agent answer, in the 11 CAPA issues (summaries, descriptions, comments), in the 3 new Confluence pages, or in the built UI bundle.
  - Demo data removed afterwards (11 issues, 8,955 rows, 3 pages).

### Known issues
- In the same answer the agent said CAPA-62 (L2_S18, closed as operator error, Done) "remains open". That is a wording error about stage, not about ML, and is not fixed here.
- The demo-plant scores are trained on 26 weeks to 7 Dec 2026, so they do not move with the time slider.
- `docs/ClosedLoop_Build_Guide.pdf` and earlier PROGRESS.md entries still mention Outside (historical record; neither is shown to users).

## Retrain pathway: retrain.py and scores upload (done 16 Dec 2026)

### What was built
- **Part A, `ml/retrain.py`** (reuses `ml/features.py`; the per-station SHAP sum moved there as `station_shap_shares`):
  - `python ml/retrain.py --data <folder> [--current ml/ml_station_scores.csv] [--out <folder>] [--weeks 26] [--dry-run] [--force]`.
  - Input: part-level CSVs with `part_id, week_start, shift, fail` and `L<l>_S<s>_F<n>` measurement columns (documented in ml/README.md). `ml/samples/parts_sample.csv` has 5,000 parts from generate_parts.py.
  - Refuses bad input with a clear message (exit 2): missing columns, labels not 0/1, dates not Mondays, duplicate part ids, non-numeric measurements. Reports stations new or missing against `--current`.
  - Rolling window (default 26 weeks), the notebook's LightGBM, 5-fold CV, MCC threshold and SHAP per station.
  - Champion/challenger on the most recent 4 weeks; switches only if the new MCC is higher, unless `--force`, and explains the decision.
  - Writes `ml_station_scores.csv` (the 6 columns), `model.txt`, `model_card.json`; `--dry-run` writes nothing.
  - `ml/tests/test_retrain.py`: 11 pytest tests.
- **Part B, "ML station scores" card on the Data tab:**
  - Shows the scores in use: an uploaded version (version, uploader, date, MCC, parts scored, stations, training range), the demo factory's bundled scores, or "Using plain failure rate".
  - Upload `ml_station_scores.csv` plus an optional `model_card.json`. The server checks the exact 6 columns, `L<n>_S<n>` codes, shares in [0,1] summing to 1 (±0.001), one MCC, rows scored and dates; unknown stations are a warning. The card must say PROMOTE and match the CSV's MCC. "Nothing is saved until you confirm"; confirm re-checks the same files (token).
  - New tables `ml_score_versions` (rows as JSON by station code, demo always FALSE) and `ml_score_events` (v071, v072). Every version is kept; "Switch back to …" undoes the last change in one click (CAPA project or Jira admins only); history list on the card.
  - The card runs pending migrations itself, like an import.
  - Precedence: active uploaded version > demo's bundled scores > plain failure rate. The demo factory skips its bundled scores when an uploaded version is active. Remove demo data never touches uploaded versions (test: only mlScoreQueries.js writes those tables, with no DELETE).
  - rank-stations returns `model.version`, `model.source`, `model.scores`; its note and the Data tab credit name the version and MCC. The prompt tells the agent to say which scores and MCC it used.

### How it was checked
- **Tests:** Vitest 334 passing (new: mlScoreUpload 21, demoFactory 2, updated mlPath/agent), pytest 11 passing. `forge lint`: no issues. Deployed to development.
- **Live on the dev site:**
  - `retrain.py` on the sample: PROMOTE (no champion), model MCC 0.25, 25 stations.
  - Empty site: card "Using plain failure rate". After Load demo factory: "The demo factory's bundled scores in use", MCC 0.45.
  - Uploaded `ml/out/ml_station_scores.csv` + `model_card.json` (Sidhartha clicked the picker; it is inside the iframe): card "Version 1 in use", MCC 0.25, 5,000 parts, 25 stations, model version 1 from retrain.py; the credit names version 1.
  - Agent ("What is driving defects on Line 2 this month?"): "model trained on the plant's part data (version 1, MCC 0.25)", L2_S32 at 7.98% (matches the file's 0.0798).
  - Switch back: card shows the demo scores (MCC 0.45); agent: L2_S32 12.75%, "MCC 0.45, demo factory scores".
  - Remove demo data (11 issues, 8,955 rows, 3 pages): card "Using plain failure rate", "Switch back to version 1" still offered, history shows both changes.

### Known issues
- 5,000 sample rows is too few for stable shares (the sample model's top station is L1_S3); the sample only shows the pipeline works.
- The pinned ml/requirements.txt has no wheels for Python 3.15; the README notes unpinned installs.
- Version 1 is left on the dev site (inactive). Uploaded versions are real data, so nothing removes them.

## M10: polish, hardening and full walkthrough (done 16 Dec 2026, dev 6.32.0)

**Built**
1. Agent correctness: get-capa-evidence, rank-stations and get-open-signals return the live Jira status and stage; the prompt states open/closed only from that. Test with a closed CAPA.
2. Production safety
   - Dev-only controls (daily check now, test leftovers, fixture loaders) live in one DevTools component shown only in development; every dev-only resolver refuses elsewhere. A test runs them as production.
   - Schema guard on every entry point (resolvers, agent actions, queue jobs, triggers, Setup, imports, demo, scores card, panel). Test.
   - Admin-only "Delete version" for uploaded scores (confirm, soft delete, history line kept). Sample version 1 deleted on the dev site.
3. Empty states with one next step; Setup-first card; plain-language errors everywhere (`src/lib/plainError.js`, static scan test that no raw `e.message` reaches a user); progress on every button. CAPA panel fill-in investigation form when Rovo is off (`src/capa/investigationForm.js`, same rules as the agent's actions).
4. Wording: "Line N · Station N", "per 100 parts", one verdict name table ("Inconclusive" everywhere), loader step "Shift supervisors and station risk scores", modest ML card text.
5. Keyboard: clickable cards work with Enter/Space; visible focus ring everywhere. Dark text on the yellow date-banner icon (was unreadable in dark theme). Scores card checks the admin role in parallel.

**Checked**
- 385 tests pass; `forge lint` clean; deployed 6.32.0 to development.
- Full walkthrough run twice on the dev site (second time after Remove demo data and a fresh load): 25 pass, 0 fail, 3 need a person. Report with screenshots (light, dark, narrow): docs/m10-walkthrough/index.html, published as the "ClosedLoop M10 walkthrough" artifact.
- Tab timings with the demo loaded: Scorecard 0.72 s, Demo 0.95 s, Problems 1.28 s, Data 1.33 s, Overview ~1.5 s. Slowest: the Setup checklist (~5.6 s, eight live checks filled in one by one) and, before this build, the scores card (3.8 s).
- 853 px (150% zoom) and 600 px widths: no sideways scrolling; all tabs readable in Jira's dark theme.

**Known issues / notes**
- Guided tour stays on @atlaskit/onboarding Spotlight: @atlaskit/spotlight is a different compositional API with no modal/manager equivalent, so switching would change the tour.
- Needs a person: importing a file with a bad row plus Undo (file picker; covered by 46 offline tests, files in docs/m10-walkthrough), and saving the Rovo-off form live (the test browser cannot drive the native dropdown in Jira's frame; covered by 5 tests). Setup-not-run state needs a fresh install (covered in code/tests).
- In the narrow CAPA panel "per 100 parts" wraps under the Normal number (cosmetic).
- Rovo's content filter can block prompts that start "It's just operator error"; ask "Could the cause be operator error instead?" in a new chat.
- On a new issue Jira shows the ClosedLoop panel only after it is added once from the issue's Apps button.
- Demo left loaded at day 90: spike CAPA-100 Fixed and closed, old operator-error closure CAPA-97 reopened.

**Next step**: wait for Sidhartha.

## Release v1.0.0 (done 16 Dec 2026; dev 6.35.0, production 2.0.0)
**Built**
- Problems row and Demo card show a reopened CAPA's latest event: "SOP change approved after reopening.
  Training under way." or "New SOP change drafted after reopening. Waiting for approval.", instead of
  repeating the reopen line (`problemSentence` in `src/lib/present.js`; 5 tests in `tests/present.test.js`).
- Confirmed in code and tests (`tests/uiAffordances.test.js`): Scorecard numbers styled as links with
  aria-labels, "Choose a corrected file", "Record the cause yourself" under Likely cause.
- Version 1.0.0 (package.json), tag `v1.0.0`, pushed. `forge deploy -e production` (Forge version 2.0.0).
  Production is not installed on the dev site.
- `docs/devpost-testing-instructions.md` (Devpost testing text); README install link placeholder and
  release notes.

**Checked**
- Vitest 34 files, 395 tests pass; pytest `ml/tests` 11 pass; `forge lint` no issues.
- Dev-only controls: `tests/devOnly.test.js` runs every dev-only resolver as production, staging and
  unknown and expects a refusal; the Demo tab renders DevTools only when `isDev` is exactly true.
- Live on the dev site: CAPA-97's row read "SOP change approved after reopening. Training under way."
  Then Remove demo data: 15 Jira issues, 9010 rows and 15 Confluence pages removed, date back to today,
  Data tab shows 0 demo rows. ML scores: none active (plain failure rate); history keeps the deleted v1.
- Manifest: no preview or development-only modules, no org-admin scopes, no external egress.
  Every module (globalPage, issuePanel, workflowValidator, rovo:agent + 10 actions, consumer, lifecycle
  trigger, daily scheduledTrigger, sql) is GA and works in production. Forge SQL production limit
  1 GiB per install. The site needs Rovo enabled for the agent; everything else works without it.

**Known issues**
- The distribution link must be created by hand in the developer console (Distribution → Edit → Sharing →
  Jira and Confluence); README and the Devpost text carry `<INSTALL_LINK>` until then.
- Spotlight (guided tour) not migrated to the newer ADS component (from M10).

**Next step**: Sidhartha creates the installation link, replaces `<INSTALL_LINK>`, submits on Devpost.
