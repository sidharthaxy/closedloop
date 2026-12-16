"""Shared feature engineering, LightGBM CV, threshold optimization, and SHAP helpers.

Used by both Part 1 (SECOM method validation) and Part 2 (ClosedLoop demo plant).
No competition-specific leak features (such as row-ID order or neighbour diffs) are used.
"""

from __future__ import annotations

import re
import resource
import warnings
from typing import Any

import numpy as np
import pandas as pd
from lightgbm import LGBMClassifier, early_stopping, log_evaluation
from sklearn.metrics import balanced_accuracy_score, matthews_corrcoef, roc_auc_score
from sklearn.model_selection import StratifiedKFold

STATION_PREFIX_RE = re.compile(r"^(L\d+_S\d+)_")


def get_peak_memory_mb() -> float:
    """Return process peak RSS in megabytes (Linux/macOS safe)."""
    import sys

    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports ru_maxrss in bytes; Linux reports in kilobytes.
    if sys.platform == "darwin":
        return float(rss) / (1024.0 * 1024.0)
    return float(rss) / 1024.0


def clean_tabular_features(
    df: pd.DataFrame,
    max_missing_frac: float = 0.50,
) -> tuple[pd.DataFrame, list[str]]:
    """Drop constant columns and columns with > max_missing_frac missing values.

    Median imputation is performed inside each CV fold to avoid data leakage.
    """
    missing_frac = df.isna().mean()
    keep_cols = missing_frac[missing_frac <= max_missing_frac].index.tolist()
    filtered = df[keep_cols]
    nunique = filtered.nunique(dropna=True)
    non_constant = nunique[nunique > 1].index.tolist()
    dropped = [c for c in df.columns if c not in non_constant]
    return df[non_constant].copy(), dropped


def build_station_features(
    df: pd.DataFrame,
    station_order: list[str] | None = None,
) -> tuple[pd.DataFrame, dict[str, list[str]], list[str]]:
    """Build per-station and path features from part-level L<l>_S<s>_F* and _D* columns.

    Returns:
        features: DataFrame of engineered + raw station features (only station-prefixed and path_).
        station_feature_map: mapping station_code -> list of feature column names for that station.
        path_features: list of path_* column names (kept separate from station SHAP shares).
    """
    f_cols_by_st: dict[str, list[str]] = {}
    d_cols_by_st: dict[str, list[str]] = {}
    for col in df.columns:
        m = STATION_PREFIX_RE.match(col)
        if not m:
            continue
        st = m.group(1)
        rest = col[len(m.group(0)):]
        if rest.startswith("F"):
            f_cols_by_st.setdefault(st, []).append(col)
        elif rest.startswith("D"):
            d_cols_by_st.setdefault(st, []).append(col)

    all_stations = sorted(set(f_cols_by_st) | set(d_cols_by_st))
    if station_order is not None:
        order_set = set(all_stations)
        ordered = [s for s in station_order if s in order_set]
        ordered.extend([s for s in all_stations if s not in ordered])
        all_stations = ordered

    feat_dict: dict[str, np.ndarray] = {}
    station_feature_map: dict[str, list[str]] = {st: [] for st in all_stations}
    visited_matrix = np.zeros((len(df), len(all_stations)), dtype=np.float32)
    all_d_min = np.full(len(df), np.inf, dtype=np.float64)
    all_d_max = np.full(len(df), -np.inf, dtype=np.float64)

    for idx, st in enumerate(all_stations):
        f_cols = sorted(f_cols_by_st.get(st, []))
        d_cols = sorted(d_cols_by_st.get(st, []))
        st_cols = f_cols + d_cols

        # Visited flag & non-null measurement count
        if f_cols:
            f_vals = df[f_cols].to_numpy(dtype=np.float32)
            n_meas = np.sum(~np.isnan(f_vals), axis=1).astype(np.float32)
            visited = (n_meas > 0).astype(np.float32)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                f_mean = np.nanmean(f_vals, axis=1).astype(np.float32)
                f_min = np.nanmin(f_vals, axis=1).astype(np.float32)
                f_max = np.nanmax(f_vals, axis=1).astype(np.float32)
        else:
            d_vals_tmp = df[d_cols].to_numpy(dtype=np.float32)
            n_meas = np.zeros(len(df), dtype=np.float32)
            visited = (np.sum(~np.isnan(d_vals_tmp), axis=1) > 0).astype(np.float32)
            f_mean = np.full(len(df), np.nan, dtype=np.float32)
            f_min = np.full(len(df), np.nan, dtype=np.float32)
            f_max = np.full(len(df), np.nan, dtype=np.float32)

        visited_matrix[:, idx] = visited

        # Include raw F measurements under the station prefix
        for col in f_cols:
            feat_dict[col] = df[col].to_numpy(dtype=np.float32)
            station_feature_map[st].append(col)

        for suffix, arr in [
            ("visited", visited),
            ("n_meas", n_meas),
            ("f_mean", f_mean),
            ("f_min", f_min),
            ("f_max", f_max),
        ]:
            name = f"{st}_{suffix}"
            feat_dict[name] = arr
            station_feature_map[st].append(name)

        # Time spent at station from D timestamps
        if d_cols:
            d_vals = df[d_cols].to_numpy(dtype=np.float64)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                st_d_min = np.nanmin(d_vals, axis=1)
                st_d_max = np.nanmax(d_vals, axis=1)
                time_spent = np.where(
                    np.isnan(st_d_min) | np.isnan(st_d_max),
                    np.nan,
                    st_d_max - st_d_min,
                ).astype(np.float32)
            valid_min = ~np.isnan(st_d_min)
            all_d_min[valid_min] = np.minimum(all_d_min[valid_min], st_d_min[valid_min])
            valid_max = ~np.isnan(st_d_max)
            all_d_max[valid_max] = np.maximum(all_d_max[valid_max], st_d_max[valid_max])
        else:
            time_spent = np.full(len(df), np.nan, dtype=np.float32)

        ts_name = f"{st}_time_spent"
        feat_dict[ts_name] = time_spent
        station_feature_map[st].append(ts_name)

        # If station had D columns only and no F columns, still allow visited signal
        if not st_cols:
            continue

    # Path features (separate group, NOT included in station shares)
    n_stations = visited_matrix.sum(axis=1).astype(np.float32)
    has_any = n_stations > 0
    first_station = np.where(has_any, np.argmax(visited_matrix > 0, axis=1), -1).astype(np.float32)
    rev_idx = np.argmax(visited_matrix[:, ::-1] > 0, axis=1)
    last_station = np.where(has_any, (len(all_stations) - 1) - rev_idx, -1).astype(np.float32)
    total_time = np.where(
        np.isfinite(all_d_min) & np.isfinite(all_d_max),
        all_d_max - all_d_min,
        np.nan,
    ).astype(np.float32)

    path_dict = {
        "path_n_stations": n_stations,
        "path_first_station": first_station,
        "path_last_station": last_station,
        "path_total_time": total_time,
    }
    feat_dict.update(path_dict)
    path_features = list(path_dict.keys())
    return pd.DataFrame(feat_dict, index=df.index), station_feature_map, path_features


def compute_ber(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    """Balanced Error Rate = 1 - balanced accuracy."""
    return float(1.0 - balanced_accuracy_score(y_true, y_pred))


def find_best_mcc_threshold(
    y_true: np.ndarray,
    probs: np.ndarray,
    n_grid: int = 300,
) -> tuple[float, float]:
    """Search candidate probability thresholds on out-of-fold predictions to maximize MCC."""
    quantiles = np.linspace(0.01, 0.99, n_grid)
    candidates = np.unique(np.concatenate([np.quantile(probs, quantiles), np.linspace(0.05, 0.95, 181)]))
    best_thr = 0.5
    best_mcc = -1.0
    for thr in candidates:
        preds = (probs >= thr).astype(int)
        if preds.sum() == 0 or preds.sum() == len(preds):
            continue
        mcc = float(matthews_corrcoef(y_true, preds))
        if mcc > best_mcc:
            best_mcc = mcc
            best_thr = float(thr)
    return best_thr, best_mcc


def run_lgbm_cv(
    X: pd.DataFrame,
    y: np.ndarray,
    n_folds: int = 5,
    seed: int = 42,
    impute_median: bool = False,
    lgbm_params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run stratified k-fold LightGBM CV with early stopping and imbalance handling."""
    skf = StratifiedKFold(n_splits=n_folds, shuffle=True, random_state=seed)
    oof_probs = np.zeros(len(y), dtype=np.float64)
    models: list[LGBMClassifier] = []
    fold_indices: list[tuple[np.ndarray, np.ndarray]] = []

    base_params: dict[str, Any] = {
        "n_estimators": 1200,
        "learning_rate": 0.03,
        "num_leaves": 31,
        "min_child_samples": 20,
        "subsample": 0.8,
        "subsample_freq": 1,
        "colsample_bytree": 0.8,
        "is_unbalance": True,
        "random_state": seed,
        "n_jobs": -1,
        "verbose": -1,
    }
    if lgbm_params:
        base_params.update(lgbm_params)

    for fold, (tr_idx, va_idx) in enumerate(skf.split(X, y)):
        X_tr = X.iloc[tr_idx].copy()
        X_va = X.iloc[va_idx].copy()
        y_tr, y_va = y[tr_idx], y[va_idx]

        if impute_median:
            medians = X_tr.median()
            X_tr = X_tr.fillna(medians)
            X_va = X_va.fillna(medians)

        params = dict(base_params)
        params["random_state"] = seed + fold
        model = LGBMClassifier(**params)
        model.fit(
            X_tr,
            y_tr,
            eval_set=[(X_va, y_va)],
            eval_metric="auc",
            callbacks=[early_stopping(50, verbose=False), log_evaluation(0)],
        )
        oof_probs[va_idx] = model.predict_proba(X_va)[:, 1]
        models.append(model)
        fold_indices.append((tr_idx, va_idx))

    best_thr, oof_mcc = find_best_mcc_threshold(y, oof_probs)
    oof_preds = (oof_probs >= best_thr).astype(int)
    oof_auc = float(roc_auc_score(y, oof_probs))
    oof_ber = compute_ber(y, oof_preds)

    fold_mccs = []
    fold_aucs = []
    fold_bers = []
    for _, va_idx in fold_indices:
        y_va = y[va_idx]
        p_va = oof_probs[va_idx]
        pred_va = (p_va >= best_thr).astype(int)
        fold_mccs.append(float(matthews_corrcoef(y_va, pred_va)))
        fold_aucs.append(float(roc_auc_score(y_va, p_va)))
        fold_bers.append(compute_ber(y_va, pred_va))

    return {
        "oof_probs": oof_probs,
        "threshold": best_thr,
        "oof_mcc": oof_mcc,
        "fold_mcc_mean": float(np.mean(fold_mccs)),
        "fold_mcc_std": float(np.std(fold_mccs)),
        "fold_mccs": fold_mccs,
        "oof_auc": oof_auc,
        "oof_ber": oof_ber,
        "fold_aucs": fold_aucs,
        "fold_bers": fold_bers,
        "models": models,
        "fold_indices": fold_indices,
    }


def compute_shap_values(
    models: list[LGBMClassifier],
    X_sample: pd.DataFrame,
    impute_median_from: pd.DataFrame | None = None,
) -> np.ndarray:
    """Compute averaged SHAP values across fold models for the positive class."""
    import shap

    X_eval = X_sample.copy()
    if impute_median_from is not None:
        X_eval = X_eval.fillna(impute_median_from.median())

    shap_sum = np.zeros(X_eval.shape, dtype=np.float64)
    for model in models:
        explainer = shap.TreeExplainer(model)
        vals = explainer.shap_values(X_eval)
        if isinstance(vals, list):
            vals = vals[1]
        elif isinstance(vals, np.ndarray) and vals.ndim == 3:
            vals = vals[:, :, 1]
        shap_sum += np.asarray(vals, dtype=np.float64)
    return shap_sum / len(models)


def station_shap_shares(
    shap_values: np.ndarray,
    feature_names: list[str],
    station_feature_map: dict[str, list[str]],
    path_features: list[str],
) -> tuple[dict[str, float], float]:
    """Sum mean |SHAP| per station (path features excluded) and normalise to shares that sum to 1.

    Returns (station -> share, path share of total |SHAP|). The same step as the notebook's Part 2.
    """
    feat_mean_abs = dict(zip(feature_names, np.mean(np.abs(shap_values), axis=0)))
    raw = {st: float(sum(feat_mean_abs.get(c, 0.0) for c in cols)) for st, cols in station_feature_map.items()}
    path_total = float(sum(feat_mean_abs.get(c, 0.0) for c in path_features))
    total = float(sum(raw.values()))
    if total <= 0:
        raise ValueError("SHAP values are all zero: the model learned nothing from the station features.")
    shares = {st: v / total for st, v in raw.items()}
    return shares, path_total / (total + path_total)
