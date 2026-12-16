# ClosedLoop ML Pipeline

Offline ML validation and station-ranking pipeline for ClosedLoop (`ml_station_scores`).

> **Note:** No Hosted *outside competition* data is used. Method validation runs on UCI SECOM (`id=179`, CC BY 4.0), and demo plant station scores are trained on deterministic synthetic part-level data matching `src/demo/factory.js`.

## Files
- [closedloop_ml.ipynb](closedloop_ml.ipynb) — Executed Hosted notebook (with outputs) for Part 1 (SECOM) and Part 2 (Demo Plant).
- [features.py](features.py) — Shared feature cleaning, station-grouped + path feature builder, stratified LightGBM CV, MCC threshold optimizer, and SHAP helper.
- [generate_parts.py](generate_parts.py) — Deterministic generator for 200,000 synthetic parts across the 25 demo plant stations and 26-week calendar.
- [ml_station_scores.csv](ml_station_scores.csv) — Station-level SHAP shares loaded into `ml_station_scores` via `npm run ml:bundle`.
- [ml_part_scores.csv](ml_part_scores.csv) — Top 2,000 highest-risk parts and their top contributing visited station.
- [secom_results.json](secom_results.json) & [secom_top_sensors.csv](secom_top_sensors.csv) — UCI SECOM CV metrics, logistic regression baseline, and top 15 sensors by mean `|SHAP|`.
- [check_outputs.py](check_outputs.py) — Validation checks for CSV schemas, station codes against `src/demo/factory.js`, SHAP share sum, and bounds.
- [requirements.txt](requirements.txt) — Pinned library versions from the Hosted CPU runtime.
- [model_card.md](model_card.md) — Full methodology, rules, metrics, limitations, and license disclosures.

## Hosted Notebook
- Private notebook URL: 

## How to Rerun
1. **On Hosted (CPU, internet enabled):** Upload [closedloop_ml.ipynb](closedloop_ml.ipynb) (or push via `hosted kernels push`), run all cells, and download the output files into `ml/`.
2. **Locally (optional, offline SECOM):** Download UCI SECOM (`secom.data`, `secom_labels.data`) into `ml/data/secom/` (gitignored via `ml/data/`), create a Python virtualenv, and install `ml/requirements.txt`:
   ```bash
   python3 -m venv .venv && source .venv/bin/activate
   pip install -r ml/requirements.txt
   ```
3. Run `jupyter nbconvert --to notebook --execute ml/closedloop_ml.ipynb --inplace` (or run cells interactively).
4. Validate exported CSVs locally before committing:
   ```bash
   python3 ml/check_outputs.py
   ```
5. (Maintainers on `main` after merge) Bundle into `src/demo/mlStationScores.js`:
   ```bash
   npm run ml:bundle
   ```

## Credits & Licenses
- **SECOM Dataset:** McCann, M. & Johnston, A. (2008). *SECOM* [Dataset]. UCI Machine Learning Repository (`id=179`), licensed under **CC BY 4.0** (`https://doi.org/10.24432/C54305`).
- **ClosedLoop Demo Plant:** Synthetic part topology and defect scenarios derived from `src/demo/factory.js`.
