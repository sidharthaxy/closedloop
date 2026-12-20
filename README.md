<p align="center">
  <img src="assets/closedloop-logo.png" alt="ClosedLoop Logo" width="120" />
</p>

<h1 align="center">ClosedLoop</h1>

<p align="center">
  <strong>An Atlassian Forge + Rovo Quality Engineering App that refuses to close a CAPA until production data proves the fix held at Day 30, 60, and 90.</strong>
</p>

<p align="center">
  Built for <strong>Atlassian Codegeist 2026</strong> · <em>Apps for Specialized Industries</em> &amp; <em>Best Agents (Rovo)</em>
</p>

<p align="center">
  <img src="assets/devpost-thumbnail.png" alt="ClosedLoop Devpost Thumbnail" width="820" />
</p>

---

## Install

**[Install ClosedLoop](https://developer.atlassian.com/console/install/139919b1-6e3d-42b1-b684-43e2f97f02fc?signature=AYABeFucViLGJzbbSzdiji%2FXTO8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBpJRuhH7cV9hxb47QIuud4AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDH0JKwRueW1YpwguVAIBEIA790k5FOrRH4iZSC5wEfEPYaZ%2F8TdHf%2BIl4X%2B54%2BVm2%2Boy158njrW2blcR4Vweb7WjLwwSASYVK73YVBQAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHNF1AlEmUGA1qBBOEaq8ucAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMWKlIlPqYZxQxZGIlAgEQgDv9gCZFTaF%2Bnfb6MNg5N4sMDHTsc9cKiD0FiXD73z6vz437AJus%2BsXgLb3yPYOn9vuiYdytkSIP2rQsQwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAScgEr51%2BzWVbxk0VGKWAcQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAz61De4WIgDD7GoQHECARCAO5PYy%2BbyN60ufthftNi%2BvaYBTkcBDQiC2I%2FR6sAcjWV3v3rHnzJdKN9Z2exC1ZnjGLkUaX2aySzldz5eAgAAAAAMAAAQAAAAAAAAAAAAAAAAAAYGG869E88kX2bZR7UFYgj%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJ%2BXBqruHSjqMc5X2tO9CylfHav5rRLCaBZg%2BLsbSMMr%2F8lki6mMAggtwxA7DBAdQIMCvSr2ZD%2FjUmwk04pb6C1CAU%3D&product=jira&product=confluence)** (Jira and Confluence; you must be a site admin of the site). Then open **Apps → ClosedLoop → Setup**,
click **Set up ClosedLoop**, and **Demo → Load demo factory**. Full testing steps: [docs/devpost-testing-instructions.md](docs/devpost-testing-instructions.md).

## Release notes

### v1.0.0 (16 Dec 2026) — Codegeist 2026 release
- A CAPA closes only when defect data proves the fix held at day 30, 60 and 90 against the pre-spike baseline
  (exact binomial test and Wilson bound, rates per part made). A Jira workflow validator blocks every other close
  except a manager's, with a systemic cause and a written reason.
- Detection on each station and defect code (p-chart, three Western Electric rules) opens CAPAs by itself
  and attaches repeats to the open one.
- ClosedLoop Quality Agent in Rovo: 10 JSON actions over precomputed data. It refuses "operator error"
  without a systemic cause, drafts SOP step changes with evidence ids, and never closes, approves or publishes.
- Approve publishes the new SOP version in Confluence, creates training tasks and an English/Hindi shift brief.
  The clock starts once 90% of the affected shift is trained.
- Demo factory, time slider, Scorecard, audit packs, CSV import with a pre-import check, ML station scores
  with version history, and a guided tour on every screen.
- Production-hardened: development-only controls are refused by the server and hidden in production
  (`tests/devOnly.test.js`); no org-admin scopes; no outside server.

## Table of Contents

1. [The Problem We Are Solving](#the-problem-we-are-solving)
2. [How ClosedLoop Works](#how-closedloop-works)
3. [Key Features](#key-features)
4. [The ClosedLoop Rovo Agent](#the-closedloop-rovo-agent)
5. [Architecture & Tech Stack](#architecture--tech-stack)
6. [Statistical & Domain Engine](#statistical--domain-engine)
7. [End-to-End Demo Walkthrough](#end-to-end-demo-walkthrough)
8. [Deploying to Atlassian Forge Yourself](#deploying-to-atlassian-forge-yourself)
9. [CSV Import Formats & Helper Scripts](#csv-import-formats--helper-scripts)
10. [Project Structure & Testing](#project-structure--testing)
11. [Build Plan vs. Shipped Scope](#build-plan-vs-shipped-scope)

---

## The Problem We Are Solving

In automotive manufacturing plants—audited under **ISO 9001** and **IATF 16949**—quality teams open **CAPA (Corrective and Preventive Action)** tickets whenever a production station starts producing too many defective parts.

In practice, traditional issue tracking breaks down in two places:

1. **Blame replaces root-cause fixes:** Tickets are often closed quickly as *"operator error"* with a verbal reminder to *"be more careful"*, leaving the real systemic failure untouched (an ambiguous Standard Operating Procedure step, a missing torque/gauge check, incomplete shift training, or an equipment issue).
2. **"Action done" is mistaken for "Problem solved":** Most tools stop tracking once a ticket moves to `Done`. Nobody goes back 30, 60, and 90 days later to verify statistically against the pre-spike baseline whether the defect rate actually returned to normal—or quietly crept back up or shifted to another station.

**ClosedLoop closes that loop inside Atlassian Cloud (Jira, Confluence, and Rovo).**
It ingests weekly production and defect data, detects true statistical spikes automatically, investigates with an evidence-grounded Rovo agent that enforces 8D/ICAM systemic root-cause discipline, routes SOP revisions through human approval and bilingual shift training, and keeps every CAPA under statistical surveillance until Day 90 proves the fix held.

---

## How ClosedLoop Works

```
┌──────────────────┐     ┌─────────────────────┐     ┌──────────────────────────┐
│ 1. Line Data CSV │ ──▶ │ 2. p-chart & WE     │ ──▶ │ 3. Jira CAPA Ticket      │
│ (or Demo Factory)│     │    Spike Detection  │     │    (station + defect)    │
└──────────────────┘     └─────────────────────┘     └──────────────────────────┘
                                                                  │
                                                                  ▼
┌──────────────────┐     ┌─────────────────────┐     ┌──────────────────────────┐
│ 6. Day 30/60/90  │ ◀── │ 5. Human Approval,  │ ◀── │ 4. Rovo Quality Agent    │
│    Verdict Loop  │     │    Training & Brief │     │    Investigates & Drafts │
└──────────────────┘     └─────────────────────┘     └──────────────────────────┘
         │
         ├── FIXED at Day 90 ──▶ Closes CAPA to Done + Generates Confluence Audit Pack
         ├── NOT_FIXED       ──▶ Reopens CAPA to In Progress (blocks repeating failed cause)
         └── Day 120 / 2nd Reopen ──▶ Escalates for Quality Manager Decision
```

1. **Detect:** Weekly production (`parts`, `defects`) and optional defect-code breakdowns are validated and imported via Forge's async event queue. A **p-chart** detector evaluates three Western Electric rules per station, shift, and defect code against an 8-week pre-spike baseline.
2. **Triage:** Low-volume anomalies (`< 5` expected defects) are logged as `WATCH` signals rather than noisy CAPAs. Real spikes automatically open a Jira `CAPA` issue (or attach new evidence to an existing open CAPA for the same station and defect code).
3. **Investigate (Rovo Agent):** Engineers ask the **ClosedLoop Quality Agent** in Rovo Chat to rank stations, inspect shift-level defect rates and SOP training coverage, and propose a root cause. Hardcoded guardrails block `"operator error"` / `"human error"` blame-only causes, block `TRAINING` if the SOP step lacks a measurable check, and verify every cited number and specification against SQL and Confluence.
4. **Correct (Human-in-the-Loop):** The agent drafts a row-level change to the Confluence SOP step table. A person reviews the before/after diff in the Jira **ClosedLoop CAPA Panel** and clicks **Approve and publish** (or **Reject with a reason**). Approval publishes the new Confluence SOP version under the approver's name, assigns shift `Training task` issues to shift supervisors (using **operator IDs only**, never operator names), and publishes an **English & Hindi** shift brief with a sign-off table.
5. **Start the Clock:** The verification clock begins on the **Effective Date ($E$)**—the *later* of SOP publication date and the date ≥ 90% of active shift operators are marked trained on the new SOP version.
6. **Prove & Enforce:** At **Day 30, 60, 90 (and 120)** after $E$, the verdict engine tests post-fix defect rates against the pre-spike baseline (`NOT_ENOUGH_DATA`, `NOT_FIXED`, `INCONCLUSIVE`, `HOLDING`, `FIXED`). A Jira **Workflow Validator** prevents closing a CAPA without a `FIXED` verdict or a manager's documented systemic closure. Every closure writes a traceability **Audit pack** in Confluence and updates the **Scorecard**.

---

## Key Features

### ClosedLoop Global Workspace (`Apps → ClosedLoop` in Jira)
A React + Atlassian Design System (ADS) Custom UI workspace (`jira:globalPage`) with six tabs:
- **Overview:** Six-stage live pipeline (`Detected`, `Investigating`, `Fixing`, `Proving`, `Closed`, `Needs manager`), *Needs your attention* cards, interactive SVG p-chart rate chart with baseline band, and *Fixes that held* summary.
- **Problems:** Full table of tracked CAPAs with stage, latest Day 30/60/90 check, and active `WATCH` signals.
- **Data:** Two-step **Check files → Import** CSV workflow for Production (`line_data.csv`), Defect Breakdown (`defects.csv`), Roster (`roster.csv`), and Training (`training.csv`), with downloadable templates, `L#_S#_F#` mapping guidance, error CSV export, and batch **Undo** (automatically cleans rows, dismisses orphaned signals, and closes batch-only CAPAs).
- **Scorecard:** Live effectiveness metrics computed directly from `verdicts`—held vs. failed fixes by systemic root-cause category, `"operator error"` closures tracked separately, average days from detection to proven fix, and clickable CAPA key drilldowns.
- **Demo:** One-click **Load demo factory** and **Remove demo data**, a 6-step interactive story checklist, and a **Move time forward** day slider (`Day 0` to `Day 120+`) that simulates future verification runs using the exact same production verdict engine.
- **Setup:** 11-step idempotent provisioning checklist for Jira (`CAPA` project, `CAPA` & `Training task` issue types, custom `ClosedLoop CAPA workflow`, `capa-close-rule` workflow validator) and Confluence (`QMS` space, `SOPs`, `Shift briefs`, `Audit packs`, `SOP template`), Shift Supervisor assignment per line/shift, and Forge SQL migration status.

### CAPA Issue Panel (`jira:issuePanel`)
Displayed automatically on issues carrying the `closedloop` entity property:
- 5-step loop progress indicator (`Detected → Investigating → Fixing → Proving → Closed`)
- **Normal / During the spike / After the fix** defect rates (`per 100 parts`)
- Likely root cause + shift-by-shift SOP training coverage bars
- Inline **SOP change diff** with **Approve and publish** / **Reject with a reason** and stale-version protection
- Shift supervisor **Mark trained** checklist (operator IDs only) with automatic clock-start polling
- **Day 30 / 60 / 90** verdict cards, **Close this CAPA** guardrails, **Audit pack** links, and expandable raw statistical breakdown

### Governance & Guardrails
- **Workflow Validator (`jira:workflowValidator`):** `capa-close-rule` blocks moving a CAPA to `Done` in Jira unless `closedloop.lastVerdict.verdict == 'FIXED'` or an administrator records a `MANAGER` closure with a systemic root cause and ≥ 30-character reason.
- **Daily Unproven-Closure Audit (`src/jobs/unproven.js`):** Daily scheduled trigger flags any CAPA found in Jira's `Done` status without SQL proof.
- **Privacy by Design:** Operator names are never stored or displayed in Jira tasks, Confluence briefs, charts, or Rovo responses—only anonymized operator IDs (e.g., `OP-L2S32B1`).
- **Non-Destructive Setup:** Every Jira/Confluence artifact created by Setup is tagged `"Created by ClosedLoop"`. Existing projects (`CAPA`) or spaces (`QMS`) are never modified; ClosedLoop picks the next available key (`CAPA2`, `QMS2`).

---

## The ClosedLoop Rovo Agent

**Agent Name:** `ClosedLoop Quality Agent` (`closedloop-agent`)  
**Prompt:** [`prompts/agent.md`](prompts/agent.md)

**Conversation Starters:**
1. *"What is driving defects on Line 2 this month?"*
2. *"Investigate the newest CAPA and propose a root cause."*
3. *"Which past CAPAs did not hold, and why?"*

### Action Modules (`manifest.yml` / `src/actions/`)

| Action Key | Verb | Inputs | Purpose |
|---|---|---|---|
| `get-open-signals` | `GET` | `line?`, `includeWatch?` | Returns open signals from the last 8 weeks (excluding low-volume `WATCH` signals unless requested). |
| `rank-stations` | `GET` | `line`, `weeks?`, `includeLowVolume?` | Ranks stations on a line by `ML_SHAP` (with the scores' version, MCC & training range) using the active uploaded scores, else the demo's bundled ones, or `FAILURE_RATE` when there are none. |
| `get-capa-evidence` | `GET` | `capaKey` | Returns defect code, verdict basis (`PER_CODE`/`TOTAL`), normal/spike/post-fix rates per 100, shift rates, SOP version, shift training coverage, and tried causes with evidence IDs. |
| `get-sop-steps` | `GET` | `capaKey?`, `pageId?` | Reads the station's Confluence SOP step table and Part Specification table (`sop-step:*`, `sop-spec:*`), plus `defectCheck` analysis. |
| `propose-root-cause` | `UPDATE` | `capaKey`, `category`, `systemicCause`, `reasoning`, `stepNo?` | Saves a root-cause proposal and comments on the CAPA. Enforces systemic-cause, anti-blame, `METHOD_FIRST`, and no-repeat-after-reopen rules. |
| `draft-sop-change` | `CREATE` | `capaKey`, `stepNo`, `newText`, `reason`, `reasonHi?`, `evidenceIds` | Saves a draft SOP step revision for human approval. Validates every `evidenceId` and blocks unsourced units/numbers (`UNSOURCED_NUMBER`) or incomplete spec citations. |
| `create-training-tasks` | `CREATE` | `capaKey` | Creates/returns per-shift Jira `Training task` issues after an SOP change is `APPROVED`. Refuses while still a draft. |
| `draft-shift-brief` | `CREATE` | `capaKey`, `language` (`en`/`hi`) | Returns the published bilingual shift brief or creates an unpublished Confluence draft. |
| `get-verdict` | `GET` | `capaKey` | Returns the latest Day 30/60/90/120 verdict (`n1`, `x1`, `p1`, 95% Wilson upper bound, exact binomial `p`-value, next check date). |
| `get-scorecard` | `GET` | `scope?` | Returns held vs. failed CAPA counts grouped by root-cause category, with operator-error closures separated. |

### Agent Safety & Grounding Rules
- **Caller Identity from Context:** Actions read `context.principal.accountId` from the Forge invocation context—never from model-supplied inputs.
- **Zero Direct Authority:** No Rovo action can close a CAPA, approve an SOP change, or publish a Confluence SOP page.
- **Anti-Hallucination & Guardrails (`src/engine/rootCause.js`, `quantities.js`, `specCitation.js`, `stepCheck.js`):**
  - Rejects `"operator error"` / `"human error"` without a systemic cause and rejects blame-only phrasing (`blameOnly`).
  - Rejects `TRAINING` with `METHOD_FIRST` if the referenced SOP step has no measurable check/tolerance (`defectCheck.hasCheck === false`).
  - Rejects any numerical quantity with a unit (`Nm`, `mm`, `°C`, `bar`, etc.) not present in the current SOP page or cited CAPA evidence (`UNSOURCED_NUMBER`), and requires full drawing/revision citations (`SPEC_SOURCE_INCOMPLETE`).
  - Rejects leaks of internal prompt instructions or action error codes (`INTERNAL_REFERENCE`) and blocks operator IDs (`OP-1042`) in prose.

---

## Architecture & Tech Stack

ClosedLoop runs **100% natively on Atlassian Forge**—no external backend servers, no Forge LLM, and no Forge Containers.

| Layer | Technology / Forge Module | Details |
|---|---|---|
| **Runtime** | `nodejs22.x` (`arm64`) | Serverless Forge functions (`src/index.js`) |
| **Database** | `sql` (`mysql` engine, `@forge/sql`) | 19 tables across migrations `v001`–`v066` (`src/db/migrations.js`) |
| **Async Processing** | `consumer` (`closedloop-jobs`, `@forge/events`) | Single-flight DB concurrency (`{ key: 'db', limit: 1 }`), up to `900s` timeout for chunked CSV imports, detection, verification batches, and demo factory seeding/removal |
| **Triggers** | `trigger` & `scheduledTrigger` | Lifecycle setup (`avi:forge:installed:app`, `avi:forge:upgraded:app`) and daily scheduled check (`daily-check`, `interval: day`) |
| **UI Surfaces** | Custom UI (React 18 + Vite + `@atlaskit/*`) | `jira:globalPage` (`dashboard`) and `jira:issuePanel` (`capa-panel`), using static CSS (`global.css`) mapped to ADS `--ds-*` tokens for CSP compliance and automatic Jira Light/Dark theming |
| **Workflow Guard** | `jira:workflowValidator` (`capa-close-rule`) | Jira expression validating `closedloop` issue properties on transitions into `Done` |
| **AI Assistant** | `rovo:agent` + 10 `action` modules | Rovo Chat integration reading precomputed SQL & Confluence state |
| **Auth Model** | `api.asUser()` & App Context | User-initiated actions (Setup, Approvals, Training, Rovo writes, Audit Packs) run as the signed-in user; background jobs and triggers run as the app |

### Forge Engineering Decisions
- **64 KB CSV Chunking:** Forge async event payloads for consumers with `> 55s` timeout are capped at 100 KB (`90 KB` enforced by resolver, `64 KB` target in browser/demo chunker) before staging in `import_chunks` and validating atomically.
- **Keyset Pagination in Forge SQL:** Forge SQL rejects parameterized `LIMIT ? OFFSET ?` (`ERROR 1210`); all batch queries use keyset pagination (`seq > ?`) with literal limits, enforced by [`tests/sqlQueries.test.js`](tests/sqlQueries.test.js).
- **CSP-Safe Design System:** Atlassian Design System runtime `xcss` `<style>` injection is blocked by default Custom UI CSP; layout and components use a static stylesheet (`static/dashboard/src/global.css`) referencing Jira's `--ds-*` CSS variables alongside `permissions.content.styles: [unsafe-inline]` for core `@atlaskit` primitives.
- **No Org Admin Required:** All scopes (`read:jira-work`, `write:jira-work`, `manage:jira-configuration`, `read:jira-user`, `write:confluence-space`, `read:space:confluence`, `read:page:confluence`, `write:page:confluence`, `delete:page:confluence`) require only site/Jira/Confluence space permissions—never an Atlassian Organization Admin.

---

## Statistical & Domain Engine

All statistical math and business logic live in [`src/engine/`](src/engine/) as pure JavaScript modules with zero Forge dependencies:

### 1. Detection (`src/engine/detection.js`, `src/engine/stats.js`)
- **Metric:** Defect rate per part made ($p = \text{defects} / \text{parts}$), never defects per day.
- **Zero-Output Skipping:** Weeks with `parts = 0` (plant shutdowns/holidays) are excluded before evaluating any rule or baseline.
- **Baseline Selection:** Last 8 active weeks prior to the spike, excluding prior signalled weeks and other CAPAs' verification windows.
- **Western Electric Rules (p-chart):** Control limits $p_0 \pm k\sqrt{\frac{p_0(1 - p_0)}{n}}$ clipped to $[0, 1]$:
  - `WE1_3SIGMA`: Single week above $p_0 + 3\sigma$
  - `WE2_2OF3_2SIGMA`: 2 of 3 consecutive weeks above $p_0 + 2\sigma$ (high side)
  - `WE3_8_ABOVE_CENTRE`: 8 consecutive weeks above $p_0$
- **Volume Gate:** Weeks with $n \cdot p_0 < 5$ (`minExpected`) record a `WATCH` signal instead of opening a CAPA.

### 2. Verification & The Five Verdicts (`src/engine/verdicts.js`, `src/engine/verification.js`, `src/engine/effectiveDate.js`)
- **Effective Date ($E$):** $\max(\text{SOP published date}, \text{date } \ge 90\% \text{ of active shift roster trained})$. Operators without training records are never assumed trained.
- **Checkpoints:** Evaluated at **Day 30, 60, 90, and 120** after $E$, strictly in order (`minExpected = 5`, `margin = 1.25`, `alphaEarly = 0.01`, `alpha = 0.05`):

| Order | Verdict | Condition | Action Taken |
|---|---|---|---|
| 1 | `NOT_ENOUGH_DATA` | $n_1 \cdot p_0 < 5$ | Waits and calculates additional parts needed (`ceil(5 / p0) - n1`). |
| 2 | `NOT_FIXED` | One-sided exact binomial test $P(X \ge x_1 \mid n_1, p_0) < \alpha$ ($\alpha = 0.01$ before Day 90, $0.05$ at Day 90+) | Reopens CAPA to `In Progress`, clears resolution, increments `reopenCount`, stops clock until new SOP change. |
| 3 | `INCONCLUSIVE` | 95% Wilson upper bound of $p_1 > 1.25 \cdot p_0$, **or** $p_1 \ge p_s$ (spike rate) | Continues watching to next checkpoint; escalates if still unresolved at Day 120. |
| 4 | `HOLDING` | Passes all above checks and $\text{day} < 90$ | Stays in `VERIFY`, posts statistical summary comment to Jira. |
| 5 | `FIXED` | Passes all above checks and $\text{day} \ge 90$ | Transitions CAPA to `Done` (`CLOSED`), queues Confluence Audit Pack, updates Scorecard. |

- **Special Cases:**
  - **Moved, Not Fixed:** If a station improves while the same defect code spikes (`NOT_FIXED` rule) on another shift at that station or at the next downstream station on the line, the verdict flags the migration.
  - **Shared Credit:** Overlapping CAPAs or SOP changes at the same station within the post-fix window receive a joint verdict note.
  - **Escalation:** Triggered automatically on a second reopen or if still `NOT_ENOUGH_DATA` / `INCONCLUSIVE` at Day 120.

---

## End-to-End Demo Walkthrough

Once installed and set up, you can run the complete Codegeist demo story on any clean Jira + Confluence site without uploading external files:

1. Open **Apps → ClosedLoop → Setup** and click **Set up ClosedLoop** (wait for all 11 Jira/Confluence checks and SQL migrations to turn green).
2. Switch to the **Demo** tab and click **Load demo factory**.
   - Loads synthetic data (3 lines, 25 stations, Shifts A & B, 44 past weeks + 20 future weeks hidden until the slider reaches them, 3 Confluence SOP pages, roster, and training records).
   - Runs real import, detection, and verification: creates **9 historical `FIXED` CAPAs**, **1 `L2_S18` CAPA closed earlier as `"operator error"`**, and **1 open story CAPA on `L2_S32` Shift B (`TORQUE_LOW`)**.
3. Open **Rovo Chat** and use the **ClosedLoop Quality Agent**:
   - Ask *"What is driving defects on Line 2 this month?"* → identifies `L2_S32` Shift B spiking (`TORQUE_LOW`).
   - Ask *"Investigate the newest CAPA and propose a root cause."* → finds Shift B is 57% trained (`4 of 7`) on `SOP-L2-S32 v4`, and Step 4 (`"Run the nutrunner on both bolts until it clicks."`) has no torque check. Try asking it to close as `"operator error"`—it refuses and proposes `METHOD` instead, then drafts Step 4 citing the page's Part Specification table (`25 ± 2 N·m`, `drawing DRW-L2-4471 rev C, note 6`).
4. Open the `L2_S32` **CAPA ticket** in Jira and view the **ClosedLoop** panel:
   - Review the before/after diff and click **Approve and publish** → publishes `SOP-L2-S32 v5` in Confluence, creates `Training task` tickets for Shifts A & B, and publishes the **English & Hindi** shift brief.
   - Click **Mark shift B trained** and select the remaining operators → once ≥ 90% trained, the verification clock starts (`E = today`).
5. Return to **Apps → ClosedLoop → Demo** and drag the **Move time forward** slider:
   - **Day 30:** `L2_S32` is `HOLDING`; `L2_S18` is `INCONCLUSIVE`.
   - **Day 60:** `L2_S32` is `HOLDING`; `L2_S18` (previously closed as `"operator error"`) comes back `NOT_FIXED` and **reopens automatically** to `In Progress`.
   - **Day 90:** `L2_S32` reaches `FIXED` and **closes automatically to `Done`**.
6. Open the **Scorecard** tab and Confluence **QMS → Audit packs** to inspect the root-cause breakdown and full audit trail.
7. Click **Remove demo data** on the **Demo** tab whenever you want to wipe all demo Jira issues, Confluence pages, and SQL rows cleanly.

---

## Deploying to Atlassian Forge Yourself

Follow these steps to build, deploy, and run your own instance of ClosedLoop on an Atlassian Cloud site.

### Prerequisites

- **Node.js 22.x** (matches `runtime.name: nodejs22.x` in `manifest.yml`) and `npm`
- **Atlassian Forge CLI** (`npm install -g @forge/cli`)
- An **Atlassian API Token** from [id.atlassian.com/manage-api-tokens](https://id.atlassian.com/manage-api-tokens)
- An Atlassian Cloud site with **Jira** (and **Confluence** for SOPs, shift briefs, and audit packs). You can provision a free 90-day developer/demo site via `forge site provision` or install onto one with `forge install --demo-site`.

### 1. Clone & Install Dependencies

```bash
git clone <your-repo-url>
cd Codegeist

# Install root Forge backend dependencies and Vitest
npm install

# Install Custom UI dependencies (used by both dashboard and capa-panel Vite builds)
npm --prefix static/dashboard install
```

### 2. Build the Custom UI Bundles & Verify Tests

```bash
# Builds both static/dashboard/build and static/capa-panel/build
npm run build:ui

# Run all offline engine & job tests (34 test files, 395 tests)
npm test
```

### 3. Register Your Own Forge App ID

`manifest.yml` ships with the original app's `app.id`. To deploy your own independent copy, log in and register a new app ID in `manifest.yml`:

```bash
forge login
forge register
```

Verify the manifest passes cleanly:

```bash
npm run lint
```

### 4. Deploy & Install (Jira + Confluence)

```bash
# Deploy to development (or use `-e production` for production)
forge deploy -e development

# Install onto Jira (required)
forge install --product jira --site <your-site>.atlassian.net --environment development

# Install onto Confluence (required for SOP step tables, shift briefs, and audit packs)
forge install --product confluence --site <your-site>.atlassian.net --environment development
```

> **Note:** `manifest.yml` declares Jira as `required: true` and Confluence as `required: false` under `app.compatibility` so a Jira-only install still succeeds, with Confluence features enabled as soon as ClosedLoop is also installed in Confluence on the same site. No Atlassian Organization Admin is required for any scope.
>
> If you later modify `permissions.scopes` in `manifest.yml`, redeploy and run `forge install --upgrade` for both Jira and Confluence.

### 5. Run First-Time Setup in Jira

1. Open your Jira site and navigate to **Apps → ClosedLoop**.
2. Open the **Setup** tab and click **Set up ClosedLoop**.
   - Requires **Administer Jira** (global permission) and Confluence **Create spaces** permission.
   - Wait ~30–60 seconds for the Forge SQL migrations (`v001`–`v072`, 22 tables) and the 11 Jira/Confluence checklist items to turn green.
3. *(Optional)* Import `roster.csv` on the **Data** tab and assign **Shift supervisors** on the **Setup** tab, or go straight to **Demo → Load demo factory** to test the full story immediately.

### Useful Development Commands

```bash
forge tunnel                   # Live-reload backend & Custom UI locally
forge logs -e development      # Tail Forge invocation & async queue logs
forge deploy -e production     # Deploy to production for distribution links
```

---

## CSV Import Formats & Helper Scripts

ClosedLoop imports four CSV formats on the **Data** tab (all-or-nothing validation; templates can be downloaded directly in the UI):

| Format | Required Columns | Purpose |
|---|---|---|
| **Line data** (`line_data.csv`) | `station_code, week_start, shift, parts, defects` | Weekly parts & total defects per station/shift (`week_start` = Monday `YYYY-MM-DD`). Creates lines & stations automatically (e.g. `L2_S32` → Line 2, Station 32). |
| **Defects by code** (`defects.csv`) | `station_code, week_start, shift, defect_code, defects` | Optional breakdown of line defects by code (e.g. `TORQUE_LOW`). Any uncoded remainder counts as `QC_FAIL`. |
| **Roster** (`roster.csv`) | `operator_id, station_code, shift, active` | Maps anonymized operator IDs (e.g. `OP-1042`, no spaces/names) to stations and shifts. |
| **Training** (`training.csv`) | `operator_id, sop_code, sop_version, completed_on` | Records SOP training dates (`YYYY-MM-DD`) per operator ID. |

### Helper Scripts (`package.json`)

```bash
npm run samples      # Generates sample CSVs (including a 5,000-row line file and invalid-row test file) in samples/
npm run fixture:m4   # Generates the 20-week + Week-2 M4 detection fixture CSVs in samples/
npm run ml:bundle    # Bundles ml/ml_station_scores.csv (if present) into src/demo/mlStationScores.js for ML_SHAP ranking
```

> **Note on the demo data:** the demo factory's data is 100% synthetic. Station codes follow the common `L#_S#_F#` convention (`L3_S32_F3850` → station `L3_S32`), and defects without a type import as `QC_FAIL`. It goes through the real import, detection and verification pipelines.

## Retraining every 90 days

The station scores the agent ranks by come from a LightGBM model with SHAP explanations. Retrain it about every 90 days on the plant's recent part-level data (see `ml/README.md` for the input format; `ml/samples/parts_sample.csv` is a 5,000-row example):

```bash
python ml/retrain.py --data <folder of part CSVs> --current ml/ml_station_scores.csv --out ml/out
```

- Trains on the last 26 weeks (`--weeks` to change) with the notebook's LightGBM, 5-fold CV, MCC threshold and SHAP-per-station steps.
- Champion/challenger: the new model replaces the current one (`model.txt` beside `--current`) only if its MCC on the most recent 4 weeks is higher, unless `--force`. The output explains the decision.
- Writes `ml_station_scores.csv`, `model.txt` and `model_card.json` to `--out`; `--dry-run` writes nothing. Bad input is refused with a clear message.
- Upload `ml_station_scores.csv` (and optionally `model_card.json`) on **Data → ML station scores**. It is checked before saving; each upload becomes a new version, an admin can switch back in one click, and the card keeps a short history. Uploaded scores are real data: Remove demo data never touches them, and the demo factory loads its bundled scores only when no uploaded version is active.
- Tests: `.venv/bin/python -m pytest ml/tests` (Python 3.12+; LightGBM on macOS needs `brew install libomp`).

---

## Project Structure & Testing

```text
├── manifest.yml                 # Forge modules, Rovo agent & 10 actions, triggers, SQL, scopes
├── package.json                 # Root dependencies & scripts (test, build:ui, lint, fixtures)
├── prompts/agent.md             # System prompt for the ClosedLoop Quality Agent
├── docs/                       # Devpost testing instructions, M10 walkthrough
├── assets/
│   ├── closedloop-logo.png      # Brand logo icon
│   └── devpost-thumbnail.png    # Devpost showcase thumbnail
├── scripts/                     # Sample CSV & ML bundling scripts
├── src/
│   ├── index.js                 # Manifest handler exports
│   ├── engine/                  # Pure JS statistical, detection, verdict, guardrail & CSV logic (no Forge imports)
│   ├── db/                      # Forge SQL migrations (v001–v066) and keyset-paged queries
│   ├── actions/                 # 10 Rovo agent action handlers + shared data/view helpers
│   ├── capa/                    # SOP approval/publish, CAPA close rules, Confluence audit pack writer
│   ├── confluence/              # Confluence REST v1/v2 clients, SOP step parser, EN/HI shift briefs
│   ├── jira/                    # Jira REST v3 clients, workflow definition builder, issue text/ADF helpers
│   ├── setup/                   # Idempotent 11-step Jira & Confluence provisioning
│   ├── jobs/                    # Async queue consumer, CSV import, detection, verification, daily trigger, demo jobs
│   ├── resolvers/               # Custom UI bridge resolvers (dashboard, CAPA panel, demo, setup)
│   └── demo/                    # Synthetic demo factory & dev test fixtures
├── static/
│   └── dashboard/               # React 18 + Vite + ADS Custom UI (builds both dashboard & capa-panel)
└── tests/                       # 28 Vitest test files (334 tests)
```

### Running Tests

```bash
npm test
```

All **34 test files (395 tests)** run offline in ~2 seconds via Vitest against an in-memory database and mock Jira/Confluence adapters—covering exact rational-arithmetic verification of `stats.js`, all five verdicts, Western Electric p-chart rules, CSV chunking & undo, idempotent Setup across busy sites, Rovo agent guardrails, SOP approval & stale-page handling, Day 30/60/90 time-slider verification, workflow validator rules, scorecard calculations, and full end-to-end demo factory runs.

---

## Build Plan vs. Shipped Scope

Compared to the optional stretch items mentioned in the early plan:
- **Shipped & Verified:** All core milestones (**M0–M9**) are implemented and tested—Forge SQL schema (`19` tables), chunked CSV import + batch Undo, automated 11-step Setup with custom `ClosedLoop CAPA workflow` & `capa-close-rule` validator, p-chart detection, Rovo Quality Agent with 10 actions & anti-blame/citation guardrails, SOP diff approval/rejection, supervisor training tasks, bilingual English/Hindi shift briefs, Day 30/60/90/120 verification engine & time slider, daily unproven-closure flagger, Scorecard, Confluence Audit Packs, and synthetic Demo Factory.
- **Left as Optional / Future Work:** Jira Service Management (JSM) field-complaint webhook ingestion, external NHTSA API pulls, and `rovo:mcp` external exposure are not enabled in the shipped `manifest.yml` (keeping the app 100% self-contained with zero external network calls).
