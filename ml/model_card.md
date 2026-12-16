# ClosedLoop ML Model Card

> **Data compliance statement:** No Hosted *outside competition* competition data is used anywhere in this model, notebook, dataset, or repository. Its competition rules restrict use of the Outside data solely to that competition.

This model card covers the two-part pipeline executed in [closedloop_ml.ipynb](closedloop_ml.ipynb) (shared implementation in [features.py](features.py)):
1. **Part 1 (Method validation on real industrial data):** UCI SECOM semiconductor manufacturing dataset.
2. **Part 2 (Demo plant scoring):** Part-level synthetic manufacturing dataset matched to ClosedLoop's demo plant (`src/demo/factory.js`).

---

## Part 1: Real-Data Validation — UCI SECOM

- **Dataset & source:** SECOM (Semiconductor Manufacturing), UCI Machine Learning Repository (`id=179`), fetched inside the Hosted notebook from the UCI archive (`secom.data`, `secom_labels.data`).
- **License:** Creative Commons Attribution 4.0 International (**CC BY 4.0**).
- **Required citation:**
  > McCann, M. & Johnston, A. (2008). *SECOM* [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C54305
- **Data profile & cleaning:**
  - `1,567` production entities × `590` sensor features (`104` failures = `6.64%`, `1,463` passes).
  - Dropped `144` features that were constant or `>50%` missing, retaining `446` features.
  - Missing values median-imputed **inside each CV fold** (fit on training fold only) to prevent leakage.
- **Validation & metrics (Stratified 5-Fold CV, `SEED=42`):**

| Model | OOF MCC | Fold MCC (mean ± std) | OOF AUC | Balanced Error Rate (BER) | MCC Threshold |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **LightGBM** (`is_unbalance=True`, `auc` early stop) | **0.1775** | **0.1783 ± 0.0274** | **0.6882** | **0.3278** | 0.0872 |
| Logistic Regression baseline (`balanced`, scaled) | 0.1432 | 0.1437 ± 0.0483 | 0.6650 | 0.4439 | 0.9207 |

- **Top 15 SECOM sensors by mean |SHAP| (`ml/secom_top_sensors.csv`):**

| Rank | Sensor | Mean \|SHAP\| | SHAP Share |
| :---: | :--- | :---: | :---: |
| 1 | `feature_59` | 0.101802 | 10.83% |
| 2 | `feature_130` | 0.047380 | 5.04% |
| 3 | `feature_103` | 0.038593 | 4.11% |
| 4 | `feature_33` | 0.036505 | 3.88% |
| 5 | `feature_519` | 0.017611 | 1.87% |
| 6 | `feature_247` | 0.015501 | 1.65% |
| 7 | `feature_489` | 0.014408 | 1.53% |
| 8 | `feature_31` | 0.013475 | 1.43% |
| 9 | `feature_200` | 0.011139 | 1.19% |
| 10 | `feature_488` | 0.010846 | 1.15% |
| 11 | `feature_115` | 0.010412 | 1.11% |
| 12 | `feature_348` | 0.010094 | 1.07% |
| 13 | `feature_58` | 0.009776 | 1.04% |
| 14 | `feature_129` | 0.009492 | 1.01% |
| 15 | `feature_19` | 0.009302 | 0.99% |

---

## Part 2: ClosedLoop Demo Plant (Synthetic Data)

### Synthetic Data Generation (`ml/generate_parts.py`)
All Part 2 data is **100% synthetic**, deterministically generated (`SEED=42`) to match the plant topology, relative capacities, 26-week calendar (`2026-06-15` to `2026-12-07`, ending at `lastFullWeek('2026-12-16')`), and CAPA story in `src/demo/factory.js`:
- **Scale & topology:** `200,000` parts across `26` Mondays, `3` lines (`L1`: 8 stations, `L2`: 9 stations, `L3`: 8 stations = `25` stations total), and `2` shifts (`A`, `B`, 50/50 split). Line shares are proportional to max shift-week capacities (`2400 : 2100 : 2600`), and each part visits its line's stations in order with visit probability `station_parts / max_line_parts`.
- **Measurements & timestamps:** Each visited station records `2–4` continuous sensor readings (`L<l>_S<s>_F<n>`) with realistic Gaussian noise plus entry/exit timestamps (`D1`, `D2`) representing ~5 min dwell time.
- **Failure probability rules (combined as independent hazards, capped at `0.95`):**
  1. **Non-station random failures:** `0.25%` (`0.0025`) part-level base rate unrelated to any station.
  2. **Per-station background noise:** `0.02%` (`0.0002`) per visited station.
  3. **Primary story cause (`L2_S32`, Door hinge bolting — `TORQUE_LOW`):** Baseline `2.0%` low-torque event rate (`F1` torque shifts from `25 ± 0.8 N·m` to `19.2 ± 2.2 N·m`, `F2` angle from `180 ± 6°` to `148 ± 14°`, `F3` cycle time `+0.4..1.4s`, longer dwell), spiking to `18.0%` on Shift B in the last two full weeks (`2026-11-30`, `2026-12-07`). Failure probability rises via a smooth sigmoid up to `+75%` as torque drops below `22.5 N·m`.
  4. **Secondary weaker cause (`L2_S18`, Door trim clip fitting — `MISSING_CLIP`):** Baseline `0.8%` clip anomaly (`F1` force drops from `45 ± 3 N` to `34 ± 3.8 N`, `F3` flush gap rises from `0.30 ± 0.08 mm` to `0.68 ± 0.14 mm`), spiking to `6.0%` on Shift A six weeks before end (`2026-11-02`, `2026-11-09`) and staying elevated at `2.5%` on Shift A in the last 4 weeks (representing an ineffective "operator error" refresher). Failure probability rises via sigmoid up to `+55%`.
  5. **Past fixed CAPAs in the 26-week window (`L2_S27`, `L3_S38`, `L3_S42`, `L3_S46`, `L3_S50`):** `2.0%` anomaly rate during their respective 2-week historical spikes early in the window (`+35%` fail risk when anomalous), dropping to `0.05%` post-fix.
- **Calibration note (v1 → v2 transparency):** In v1 (`0.4%` random base + `0.05%` per-station noise + `0.7%` baseline / `7.5%` spike at `L2_S32`, `binary_logloss` early stop), ~80% of all failures were pure coin flips (`OOF MCC = 0.2197`, `AUC = 0.6225`) and `L2_S32` ranked #7 behind `L2_S34`. For v2, we lowered pure coin-flip background noise (`0.25%` / `0.02%`), calibrated the `L2_S32` and `L2_S18` physical fault rates as documented above, increased `min_child_samples=50`, and switched LightGBM early stopping to `auc`.

### Features, Leakage Exclusion & Metrics
- **Features (`220` total):** Per-station raw readings (`L<l>_S<s>_F<n>`), `visited`, `n_meas`, `f_mean`, `f_min`, `f_max`, `time_spent`, plus `4` path-level features (`path_n_stations`, `path_first_station`, `path_last_station`, `path_total_time`).
- **Excluded features:** No part `Id`, row-order/neighbour leak features, `shift`, or `week_start` are passed to the model.
- **Results (`200,000` parts, `1,997` failures = `0.9985%`, runtime `69.43 s`, peak RSS `1,577.86 MB` on Hosted CPU):**
  - **LightGBM 5-fold CV:** OOF MCC = **`0.4520`** (fold mean **`0.4542 ± 0.0384`**), AUC = **`0.7820`**, BER = **`0.2546`**, MCC threshold = `0.3100`.
  - **Simple spike-rule baseline** (visited `L2_S32` on Shift B in last 2 weeks): MCC = `0.1016`.
  - **Path group SHAP:** `3.34%` of total mean `|SHAP|` (reported separately and **excluded** from station shares).

### Top 10 Stations by `shap_share` (`SHAP_ROWS = 5,000`)

| Rank | Station | SHAP Share | Raw Failure Rate (among visited) | Visited Parts |
| :---: | :--- | :---: | :---: | :---: |
| 1 | **`L2_S32`** | **12.75%** (`0.127514`) | 2.185% | 56,294 |
| 2 | `L2_S15` | 8.78% (`0.087753`) | 2.134% | 59,142 |
| 3 | `L3_S46` | 6.20% (`0.061964`) | 0.635% | 67,534 |
| 4 | `L3_S50` | 6.16% (`0.061562`) | 0.638% | 61,942 |
| 5 | `L2_S27` | 5.87% (`0.058721`) | 2.095% | 53,460 |
| 6 | `L3_S38` | 5.68% (`0.056844`) | 0.626% | 73,194 |
| 7 | `L2_S18` | 5.62% (`0.056235`) | 2.158% | 56,243 |
| 8 | `L1_S10` | 5.26% (`0.052569`) | 0.418% | 61,911 |
| 9 | `L1_S3` | 4.83% (`0.048348`) | 0.409% | 67,664 |
| 10 | `L2_S34` | 4.48% (`0.044818`) | 2.151% | 56,249 |

*(Note: All Line 2 stations show ~2.1% raw failure rate because final QC pass/fail is recorded at end-of-line and shared across every Line 2 station the part visited; SHAP cleanly isolates `L2_S32` at #1 because its measurements actually drive failures.)*

---

## Intended Use & Limitations
- **What the scores CAN say:** **Where to look.** `shap_share` ranks which stations' measurements and presence account for the largest share of predicted final-QC failure risk across the line, separating true drivers (like `L2_S32`) from downstream co-visited stations (like `L2_S34`).
- **What the scores CANNOT say:** **Why a station failed or when a shift spike started.** The model does not inspect operator training coverage, SOP revisions, or shift handovers, and final-QC labels alone cannot pinpoint root cause (`METHOD` vs `EQUIPMENT` vs `TRAINING`). ClosedLoop's Rovo agent must combine these station rankings with p-chart spike timing, SOP steps, and training records before recommending a CAPA action.
