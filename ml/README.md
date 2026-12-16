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
- [retrain.py](retrain.py) — One-command retrain on new part-level data with a champion/challenger check (see below).
- [samples/parts_sample.csv](samples/parts_sample.csv) — 5,000 synthetic parts from `generate_parts.py` in the retrain input format, to try it.
- [tests/test_retrain.py](tests/test_retrain.py) — pytest checks for retrain.py.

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

## Retraining (retrain.py)

```bash
python3 -m venv .venv && .venv/bin/pip install -r ml/requirements.txt pytest   # macOS also needs: brew install libomp
# The pins match the notebook runtime (Python 3.11/3.12). On newer Python, install the same packages unpinned:
# .venv/bin/pip install numpy pandas scikit-learn lightgbm shap pytest
.venv/bin/python ml/retrain.py --data <folder> --current ml/ml_station_scores.csv --out ml/out
```

Options: `--weeks N` (rolling window, default 26), `--dry-run` (writes nothing), `--force` (replace the current model even if the new one is not better).

**Input:** one or more `.csv` files in `--data`, one row per part:

| Column | Meaning |
| :--- | :--- |
| `part_id` | Unique id of the part |
| `week_start` | Monday of the part's production week, `YYYY-MM-DD` |
| `shift` | Shift that made the part (for example `A`, `B`) |
| `fail` | Final quality result: `1` failed, `0` passed |
| `L<l>_S<s>_F<n>` | Measurements at line `l`, station `s` (empty when the part did not visit the station). At least one is required. |
| `L<l>_S<s>_D<n>` | Optional entry/exit timestamps at the station, used for time spent there |

Other columns are ignored. Bad input (a missing column, a `fail` that is not 0/1, a date that is not a Monday, duplicate part ids, no measurement columns) stops with a message and exit code 2. Stations that are new or missing compared with `--current` are listed.

**What it does:**
1. Keeps the last `--weeks` weeks up to the newest week in the data.
2. Champion/challenger: the challenger is trained (5-fold LightGBM CV, MCC threshold, as in the notebook) on the window without its last 4 weeks and scored on those 4 weeks. The champion is the `model.txt` beside `--current`, with its threshold from the `model_card.json` there, scored on the same weeks. The new model replaces it only if its MCC is higher, or with `--force`. The output explains the decision. With no `model.txt` the new model is the first one.
3. If the new model wins: CV on the whole window for the published MCC (out-of-fold) and SHAP station shares, then one model refit on the whole window. Writes `ml_station_scores.csv` (the 6 columns the app expects), `model.txt` and `model_card.json` (version, date, rows, weeks, old and new MCC, decision, threshold). If it loses: writes only `model_card.json` with the reason; there is nothing to upload.

Then upload `ml_station_scores.csv` (and optionally `model_card.json`) on ClosedLoop's **Data** tab, card **ML station scores**. Keep `model.txt` and `model_card.json` beside the scores file you pass as `--current` next time.

Try it on the sample (5,000 parts are too few for stable shares; the notebook's 200,000 parts rank `L2_S32` first):
```bash
.venv/bin/python ml/retrain.py --data ml/samples --out ml/out
.venv/bin/python -m pytest -q ml/tests
```

## Credits & Licenses
- **SECOM Dataset:** McCann, M. & Johnston, A. (2008). *SECOM* [Dataset]. UCI Machine Learning Repository (`id=179`), licensed under **CC BY 4.0** (`https://doi.org/10.24432/C54305`).
- **ClosedLoop Demo Plant:** Synthetic part topology and defect scenarios derived from `src/demo/factory.js`.
