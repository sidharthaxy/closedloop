"""Retrain ClosedLoop's station scores on new part-level data, with a champion/challenger check.

Usage:
    python ml/retrain.py --data <folder> [--current ml/ml_station_scores.csv] [--out <folder>]
                         [--weeks 26] [--dry-run] [--force]

Input: one or more CSV files in --data, one row per part, with the columns
    part_id      unique id of the part
    week_start   Monday of the part's production week, YYYY-MM-DD
    shift        shift that made the part (any text, e.g. A or B)
    fail         final quality result: 1 = failed, 0 = passed
    L<l>_S<s>_F<n>   measurements taken at line l, station s (empty when the part did not visit it)
    L<l>_S<s>_D<n>   optional entry/exit timestamps at the station (used for time spent)

Steps (the same LightGBM, 5-fold CV, MCC threshold and SHAP-per-station steps as the notebook,
all from ml/features.py):
    1. Validate the input and compare its stations with the current scores.
    2. Keep the last --weeks weeks (default 26) up to the newest week in the data.
    3. Challenger: CV on that window without its last 4 weeks, then score those 4 weeks.
       Champion: the model.txt next to --current (with its threshold from model_card.json), scored
       on the same 4 weeks. The challenger replaces the champion only if its MCC is higher (or --force).
    4. If it does: CV on the whole window for the published MCC and SHAP station shares, refit one
       model on the whole window, and write ml_station_scores.csv, model.txt and model_card.json.
       If it does not: write model_card.json only, explaining why.
--dry-run does everything except write files. Exit code 0 on success, 2 on bad input.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import warnings
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import features  # noqa: E402  (shared feature, CV, threshold and SHAP code)

REQUIRED = ["part_id", "week_start", "shift", "fail"]
MEAS_RE = re.compile(r"^(L\d+_S\d+)_F\d+$")
TIME_RE = re.compile(r"^(L\d+_S\d+)_D\d+$")
STATION_RE = re.compile(r"^L(\d+)_S(\d+)$")
SCORE_COLUMNS = ["station_code", "shap_share", "model_mcc", "rows_scored", "trained_from", "trained_to"]
HOLDOUT_WEEKS = 4
N_FOLDS = 5
SEED = 42
SHAP_ROWS = 5000
# The notebook's Part 2 settings for the demo plant.
LGBM_PARAMS = {
    "n_estimators": 800,
    "learning_rate": 0.04,
    "num_leaves": 31,
    "min_child_samples": 50,
    "colsample_bytree": 0.8,
    "subsample": 0.8,
    "is_unbalance": True,
}


# Library notices about newer APIs (LightGBM's eval_set, SHAP's list output): features.py handles both.
warnings.filterwarnings("ignore", message=".*eval_set.*is deprecated.*")
warnings.filterwarnings("ignore", message=".*TreeExplainer shap values output has changed.*")


class BadInput(Exception):
    """Input that retrain.py refuses, with a message for the person running it."""


def station_key(code: str) -> tuple[int, int]:
    m = STATION_RE.match(code)
    return (int(m.group(1)), int(m.group(2))) if m else (10**6, 10**6)


# ---------- input ----------


def load_parts(folder: Path) -> pd.DataFrame:
    if not folder.is_dir():
        raise BadInput(f"--data {folder} is not a folder.")
    files = sorted(p for p in folder.iterdir() if p.suffix.lower() == ".csv")
    if not files:
        raise BadInput(f"No .csv files in {folder}.")
    frames = []
    for f in files:
        try:
            frames.append(pd.read_csv(f, dtype={"part_id": str, "week_start": str, "shift": str}))
        except Exception as e:  # noqa: BLE001
            raise BadInput(f"{f.name} could not be read as CSV: {e}") from e
        missing = [c for c in REQUIRED if c not in frames[-1].columns]
        if missing:
            raise BadInput(f"{f.name} is missing the column(s) {', '.join(missing)}. Required: {', '.join(REQUIRED)}.")
    return pd.concat(frames, ignore_index=True)


def validate(df: pd.DataFrame) -> list[str]:
    """Raise BadInput on bad rows. Returns the station codes that have measurements."""
    meas_cols = [c for c in df.columns if MEAS_RE.match(c)]
    if not meas_cols:
        raise BadInput("No measurement columns. Name them L<line>_S<station>_F<n>, for example L2_S32_F1.")
    if df.empty:
        raise BadInput("The files have no rows.")
    if df["part_id"].isna().any():
        raise BadInput(f"{int(df['part_id'].isna().sum())} row(s) have no part_id.")
    dup = df["part_id"][df["part_id"].duplicated()]
    if len(dup):
        raise BadInput(f"part_id must be unique: {len(dup)} duplicate(s), for example {dup.iloc[0]}.")
    if df["shift"].isna().any():
        raise BadInput(f"{int(df['shift'].isna().sum())} row(s) have no shift.")

    fail = pd.to_numeric(df["fail"], errors="coerce")
    bad = df.loc[~fail.isin([0, 1]), ["part_id", "fail"]]
    if len(bad):
        r = bad.iloc[0]
        raise BadInput(f"fail must be 0 or 1: {len(bad)} row(s) are not, for example part {r['part_id']} has {r['fail']!r}.")
    df["fail"] = fail.astype(int)

    weeks = pd.to_datetime(df["week_start"], format="%Y-%m-%d", errors="coerce")
    bad = df.loc[weeks.isna(), ["part_id", "week_start"]]
    if len(bad):
        r = bad.iloc[0]
        raise BadInput(f"week_start must be a date YYYY-MM-DD: {len(bad)} row(s) are not, for example part {r['part_id']} has {r['week_start']!r}.")
    not_monday = df.loc[weeks.dt.day_of_week != 0, ["part_id", "week_start"]]
    if len(not_monday):
        r = not_monday.iloc[0]
        raise BadInput(f"week_start must be a Monday: {len(not_monday)} row(s) are not, for example part {r['part_id']} has {r['week_start']} ({weeks[not_monday.index[0]].day_name()}).")
    df["week_start"] = weeks.dt.date.astype(str)

    non_numeric = [c for c in meas_cols if not pd.api.types.is_numeric_dtype(df[c])]
    if non_numeric:
        raise BadInput(f"Measurement columns must be numbers: {', '.join(non_numeric[:5])} are not.")
    return sorted({MEAS_RE.match(c).group(1) for c in meas_cols}, key=station_key)


def read_current(path: Path | None) -> tuple[list[str], dict | None, Path | None]:
    """Current station codes, its model card (if any) and its model file (if any)."""
    if path is None or not path.exists():
        return [], None, None
    cur = pd.read_csv(path)
    codes = sorted(cur["station_code"].astype(str).tolist(), key=station_key) if "station_code" in cur.columns else []
    card_path, model_path = path.parent / "model_card.json", path.parent / "model.txt"
    card = json.loads(card_path.read_text()) if card_path.exists() else None
    return codes, card, (model_path if model_path.exists() else None)


# ---------- training ----------


def window_of(df: pd.DataFrame, weeks: int) -> tuple[pd.DataFrame, str, str]:
    newest = date.fromisoformat(df["week_start"].max())
    first = (newest - timedelta(days=7 * (weeks - 1))).isoformat()
    win = df[df["week_start"] >= first].copy()
    return win, str(win["week_start"].min()), newest.isoformat()


def check_labels(y: np.ndarray, what: str, need: int) -> None:
    n_fail = int(y.sum())
    if n_fail < need or n_fail == len(y):
        raise BadInput(f"{what} has {n_fail} failed part(s) out of {len(y)}: at least {need} failed and some passed parts are needed.")


def mcc_at(y: np.ndarray, probs: np.ndarray, threshold: float) -> float:
    from sklearn.metrics import matthews_corrcoef

    preds = (probs >= threshold).astype(int)
    if preds.min() == preds.max():  # all one class: MCC is undefined, count it as no skill
        return 0.0
    return float(matthews_corrcoef(y, preds))


def build(df: pd.DataFrame, stations: list[str]):
    keep = REQUIRED + [c for c in df.columns if MEAS_RE.match(c) or TIME_RE.match(c)]
    return features.build_station_features(df[keep], station_order=stations)


def challenger_on_holdout(win: pd.DataFrame, stations: list[str], holdout_from: str) -> dict:
    train, hold = win[win["week_start"] < holdout_from], win[win["week_start"] >= holdout_from]
    X_tr, _, _ = build(train, stations)
    y_tr = train["fail"].to_numpy()
    check_labels(y_tr, f"The training weeks before {holdout_from}", N_FOLDS)
    cv = features.run_lgbm_cv(X_tr, y_tr, n_folds=N_FOLDS, seed=SEED, lgbm_params=LGBM_PARAMS)
    X_ho, _, _ = build(hold, stations)
    X_ho = X_ho.reindex(columns=X_tr.columns)
    probs = np.mean([m.predict_proba(X_ho)[:, 1] for m in cv["models"]], axis=0)
    return {"mcc": mcc_at(hold["fail"].to_numpy(), probs, cv["threshold"]), "threshold": cv["threshold"]}


def champion_on_holdout(model_path: Path, card: dict | None, hold: pd.DataFrame, stations: list[str]) -> dict:
    import lightgbm as lgb

    booster = lgb.Booster(model_file=str(model_path))
    X_ho, _, _ = build(hold, stations)
    X_ho = X_ho.reindex(columns=booster.feature_name())  # features it knew; new ones dropped, missing ones empty
    threshold = float(card["threshold"]) if card and "threshold" in card else 0.5
    probs = booster.predict(X_ho)
    return {"mcc": mcc_at(hold["fail"].to_numpy(), probs, threshold), "threshold": threshold, "thresholdKnown": bool(card and "threshold" in card)}


def train_final(win: pd.DataFrame, stations: list[str]) -> dict:
    from lightgbm import LGBMClassifier

    X, fmap, path_feats = build(win, stations)
    y = win["fail"].to_numpy()
    check_labels(y, "The training window", N_FOLDS)
    cv = features.run_lgbm_cv(X, y, n_folds=N_FOLDS, seed=SEED, lgbm_params=LGBM_PARAMS)
    sample = X.sample(n=min(SHAP_ROWS, len(X)), random_state=SEED)
    shap_vals = features.compute_shap_values(cv["models"], sample)
    shares, path_share = features.station_shap_shares(shap_vals, list(X.columns), fmap, path_feats)
    iters = [m.best_iteration_ or LGBM_PARAMS["n_estimators"] for m in cv["models"]]
    params = {**LGBM_PARAMS, "n_estimators": max(10, int(np.mean(iters))), "random_state": SEED, "verbose": -1,
              "subsample_freq": 1, "n_jobs": -1}
    final = LGBMClassifier(**params).fit(X, y)
    return {"cv": cv, "shares": shares, "pathShare": path_share, "rowsScored": len(sample), "model": final}


def scores_frame(shares: dict[str, float], mcc: float, rows: int, t_from: str, t_to: str) -> pd.DataFrame:
    out = pd.DataFrame(
        [{"station_code": st, "shap_share": round(v, 8)} for st, v in shares.items()]
    ).sort_values("shap_share", ascending=False, kind="stable").reset_index(drop=True)
    out.loc[0, "shap_share"] = round(float(out.loc[0, "shap_share"]) + 1.0 - float(out["shap_share"].sum()), 8)
    out["model_mcc"] = round(mcc, 6)
    out["rows_scored"] = int(rows)
    out["trained_from"], out["trained_to"] = t_from, t_to
    return out[SCORE_COLUMNS]


def decide(new_mcc: float, old_mcc: float | None, force: bool) -> tuple[str, str]:
    """PROMOTE or KEEP, with the reason in plain words."""
    if old_mcc is None:
        return "PROMOTE", "There is no current model to compare with, so the new model becomes the first one."
    if new_mcc > old_mcc:
        return "PROMOTE", f"The new model scored MCC {new_mcc:.3f} on the most recent {HOLDOUT_WEEKS} weeks, higher than the current model's {old_mcc:.3f}."
    if force:
        return "PROMOTE", f"--force: the new model replaces the current one although its MCC {new_mcc:.3f} is not higher than {old_mcc:.3f}."
    return "KEEP", f"The new model scored MCC {new_mcc:.3f} on the most recent {HOLDOUT_WEEKS} weeks, not higher than the current model's {old_mcc:.3f}, so the current scores stay. Nothing to upload (use --force to replace them anyway)."


# ---------- main ----------


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Retrain ClosedLoop station scores (champion/challenger).")
    ap.add_argument("--data", required=True, type=Path, help="folder with part-level CSV files")
    ap.add_argument("--current", type=Path, default=None, help="current ml_station_scores.csv (model.txt and model_card.json beside it)")
    ap.add_argument("--out", type=Path, default=Path("ml/out"), help="output folder (default ml/out)")
    ap.add_argument("--weeks", type=int, default=26, help="rolling training window in weeks (default 26)")
    ap.add_argument("--dry-run", action="store_true", help="do everything except write files")
    ap.add_argument("--force", action="store_true", help="replace the current model even if the new one is not better")
    args = ap.parse_args(argv)

    try:
        if args.weeks < HOLDOUT_WEEKS + 2:
            raise BadInput(f"--weeks must be at least {HOLDOUT_WEEKS + 2} (the last {HOLDOUT_WEEKS} weeks are held out for the comparison).")
        df = load_parts(args.data)
        stations = validate(df)
        cur_codes, cur_card, cur_model = read_current(args.current)
        new_st = [s for s in stations if cur_codes and s not in cur_codes]
        gone = [s for s in cur_codes if s not in stations]
        print(f"Input: {len(df):,} parts, {int(df['fail'].sum()):,} failed, {len(stations)} stations, weeks {df['week_start'].min()} to {df['week_start'].max()}.")
        if cur_codes:
            print(f"Compared with the current scores ({len(cur_codes)} stations): new {', '.join(new_st) or 'none'}; missing {', '.join(gone) or 'none'}.")

        win, t_from, t_to = window_of(df, args.weeks)
        holdout_from = (date.fromisoformat(t_to) - timedelta(days=7 * (HOLDOUT_WEEKS - 1))).isoformat()
        hold = win[win["week_start"] >= holdout_from]
        print(f"Window: last {args.weeks} weeks, {t_from} to {t_to} ({len(win):,} parts). Comparison weeks: {holdout_from} to {t_to} ({len(hold):,} parts, {int(hold['fail'].sum())} failed).")
        check_labels(hold["fail"].to_numpy(), f"The comparison weeks {holdout_from} to {t_to}", 1)

        challenger = challenger_on_holdout(win, stations, holdout_from)
        champion = champion_on_holdout(cur_model, cur_card, hold, stations) if cur_model else None
        if champion and cur_card and str(cur_card.get("weeks", {}).get("to", "")) >= holdout_from:
            print(f"Note: the current model was trained on weeks up to {cur_card['weeks']['to']}, including some comparison weeks, so its MCC there is optimistic.")
        if champion and not champion["thresholdKnown"]:
            print("Note: the current model has no threshold in model_card.json; 0.5 was used for it.")
        decision, reason = decide(challenger["mcc"], champion["mcc"] if champion else None, args.force)
        print(f"Challenger MCC {challenger['mcc']:.3f}; champion MCC {'none' if champion is None else format(champion['mcc'], '.3f')}. Decision: {decision}. {reason}")

        version = int(cur_card.get("version", 0)) + 1 if cur_card else 1
        card = {
            "version": version if decision == "PROMOTE" else (cur_card or {}).get("version"),
            "date": date.today().isoformat(),
            "rows": int(len(win)),
            "weeks": {"count": args.weeks, "from": t_from, "to": t_to, "comparison_from": holdout_from},
            "old_mcc": None if champion is None else round(champion["mcc"], 6),
            "new_mcc": round(challenger["mcc"], 6),
            "decision": decision,
            "reason": reason,
            "stations": {"count": len(stations), "new": new_st, "missing": gone},
        }
        out_scores = None
        if decision == "PROMOTE":
            final = train_final(win, stations)
            out_scores = scores_frame(final["shares"], final["cv"]["oof_mcc"], final["rowsScored"], t_from, t_to)
            card.update({"model_mcc": round(final["cv"]["oof_mcc"], 6), "threshold": round(final["cv"]["threshold"], 6),
                         "rows_scored": final["rowsScored"], "path_share": round(final["pathShare"], 6)})
            top = out_scores.iloc[0]
            print(f"New scores: model MCC {card['model_mcc']:.3f} (5-fold OOF), top station {top['station_code']} at {top['shap_share']:.2%}, {final['rowsScored']:,} rows scored.")

        if args.dry_run:
            print("--dry-run: nothing written.")
            return 0
        args.out.mkdir(parents=True, exist_ok=True)
        if out_scores is not None:
            out_scores.to_csv(args.out / "ml_station_scores.csv", index=False)
            final["model"].booster_.save_model(str(args.out / "model.txt"))
        (args.out / "model_card.json").write_text(json.dumps(card, indent=2) + "\n")
        written = ["ml_station_scores.csv", "model.txt", "model_card.json"] if out_scores is not None else ["model_card.json"]
        print(f"Wrote {', '.join(written)} to {args.out}.")
        return 0
    except BadInput as e:
        print(f"Refused: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
