"""Deterministic synthetic part-level data generator for the ClosedLoop demo plant.

All station codes, lines, shifts, weekly volumes, calendar alignment, and defect stories
are derived from src/demo/factory.js. No Outside competition data is used.
"""

from __future__ import annotations

import argparse
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

# Exact 25 stations from src/demo/factory.js (STATIONS, lines 46-72).
# Ordered along each line by station number (L3_S36 precedes L3_S38..S50 on Line 3).
LINE_STATIONS: dict[str, list[tuple[str, int]]] = {
    "L1": [
        ("L1_S3", 2400),
        ("L1_S5", 2400),
        ("L1_S8", 2200),
        ("L1_S10", 2200),
        ("L1_S12", 2000),
        ("L1_S14", 2000),
        ("L1_S17", 1800),
        ("L1_S20", 1800),
    ],
    "L2": [
        ("L2_S12", 2100),
        ("L2_S15", 2100),
        ("L2_S18", 2000),
        ("L2_S21", 2000),
        ("L2_S24", 1900),
        ("L2_S27", 1900),
        ("L2_S30", 2000),
        ("L2_S32", 2000),
        ("L2_S34", 2000),
    ],
    "L3": [
        ("L3_S36", 2600),
        ("L3_S38", 2600),
        ("L3_S40", 2600),
        ("L3_S42", 2500),
        ("L3_S44", 2500),
        ("L3_S46", 2400),
        ("L3_S48", 2400),
        ("L3_S50", 2200),
    ],
}

ALL_STATIONS: list[str] = [st for line in ("L1", "L2", "L3") for st, _ in LINE_STATIONS[line]]

# Number of F-measurements per station (2-4 per station; 4 for key story/audit stations).
STATION_SPECS: dict[str, list[tuple[str, float, float]]] = {
    # (col_suffix, normal_mean, normal_std)
    "L1_S3": [("F1", 185.0, 6.0), ("F2", 22.0, 1.2), ("F3", 1.8, 0.25)],
    "L1_S5": [("F1", 190.0, 5.5), ("F2", 21.5, 1.1), ("F3", 3.1, 0.30)],
    "L1_S8": [("F1", 42.0, 2.5), ("F2", 5.4, 0.4)],
    "L1_S10": [("F1", 12.0, 0.4), ("F2", 0.35, 0.08), ("F3", 6.2, 0.5)],
    "L1_S12": [("F1", 0.20, 0.05), ("F2", 3.8, 0.3)],
    "L1_S14": [("F1", 38.0, 2.2), ("F2", 480.0, 22.0), ("F3", 5.0, 0.4)],
    "L1_S17": [("F1", 18.0, 0.9), ("F2", 95.0, 4.0)],
    "L1_S20": [("F1", 0.15, 0.04), ("F2", 2.9, 0.25)],
    "L2_S12": [("F1", 0.18, 0.04), ("F2", 3.1, 0.25)],
    "L2_S15": [("F1", 36.0, 2.0), ("F2", 1.5, 0.2), ("F3", 4.0, 0.35)],
    "L2_S18": [("F1", 45.0, 3.0), ("F2", 12.0, 0.5), ("F3", 0.30, 0.08), ("F4", 3.6, 0.3)],
    "L2_S21": [("F1", 98.0, 1.2), ("F2", 2.4, 0.2)],
    "L2_S24": [("F1", 28.0, 1.0), ("F2", 160.0, 7.0), ("F3", 3.9, 0.3)],
    "L2_S27": [("F1", 15.0, 0.6), ("F2", 0.25, 0.06), ("F3", 4.5, 0.4)],
    "L2_S30": [("F1", 0.22, 0.05), ("F2", 3.2, 0.3)],
    # L2_S32: Door hinge bolting (SOP-L2-S32 spec: 25 +- 2 N*m)
    "L2_S32": [("F1", 25.0, 0.8), ("F2", 180.0, 6.0), ("F3", 4.2, 0.4), ("F4", 0.05, 0.02)],
    "L2_S34": [("F1", 22.0, 0.9), ("F2", 0.08, 0.02), ("F3", 3.5, 0.3)],
    "L3_S36": [("F1", 0.16, 0.04), ("F2", 2.8, 0.2)],
    "L3_S38": [("F1", 120.0, 3.5), ("F2", 0.04, 0.015), ("F3", 6.5, 0.5)],
    "L3_S40": [("F1", 34.0, 1.8), ("F2", 3.7, 0.3)],
    "L3_S42": [("F1", 52.0, 2.5), ("F2", 14.0, 0.6), ("F3", 7.1, 0.5)],
    "L3_S44": [("F1", 115.0, 3.0), ("F2", 0.05, 0.015), ("F3", 5.8, 0.4)],
    "L3_S46": [("F1", 40.0, 2.4), ("F2", 0.28, 0.07)],
    "L3_S48": [("F1", 97.5, 1.5), ("F2", 2.2, 0.2)],
    "L3_S50": [("F1", 13.8, 0.3), ("F2", 35.0, 1.8), ("F3", 4.8, 0.4)],
}


def last_full_week(today_iso: str) -> date:
    """Match lastFullWeek(today) from src/demo/agentFixture.js."""
    d = date.fromisoformat(today_iso)
    dow = d.weekday()  # Monday = 0, Sunday = 6
    this_monday = d - timedelta(days=dow)
    return this_monday if dow == 6 else this_monday - timedelta(days=7)


def get_calendar_weeks(today_iso: str = "2026-12-16", n_weeks: int = 26) -> list[str]:
    """Return the n_weeks Monday YYYY-MM-DD strings ending at last_full_week(today_iso)."""
    last_w = last_full_week(today_iso)
    return [(last_w - timedelta(days=7 * (n_weeks - 1 - i))).isoformat() for i in range(n_weeks)]


def generate_parts(
    n_parts: int = 200_000,
    n_weeks: int = 26,
    today_iso: str = "2026-12-16",
    seed: int = 42,
) -> pd.DataFrame:
    """Generate ~n_parts synthetic parts over n_weeks matching src/demo/factory.js."""
    rng = np.random.default_rng(seed)
    weeks = get_calendar_weeks(today_iso, n_weeks)

    # Line allocation proportional to factory.js max shift-week volumes (L1=2400, L2=2100, L3=2600).
    line_names = np.array(["L1", "L2", "L3"])
    line_weights = np.array([2400.0, 2100.0, 2600.0])
    line_weights /= line_weights.sum()

    part_weeks_idx = rng.integers(0, n_weeks, size=n_parts)
    part_lines = rng.choice(line_names, size=n_parts, p=line_weights)
    part_shifts = rng.choice(np.array(["A", "B"]), size=n_parts, p=[0.5, 0.5])

    data: dict[str, np.ndarray] = {
        "Id": np.arange(1, n_parts + 1, dtype=np.int64),
        "week_start": np.array([weeks[i] for i in part_weeks_idx]),
        "week_idx": part_weeks_idx.astype(np.int32),
        "line": part_lines,
        "shift": part_shifts,
    }

    # Initialize all F and D columns as NaN float32
    for st in ALL_STATIONS:
        for suffix, _, _ in STATION_SPECS[st]:
            data[f"{st}_{suffix}"] = np.full(n_parts, np.nan, dtype=np.float32)
        data[f"{st}_D1"] = np.full(n_parts, np.nan, dtype=np.float32)
        data[f"{st}_D2"] = np.full(n_parts, np.nan, dtype=np.float32)

    # Running timestamp offset (hours from week start) per part
    base_time = rng.uniform(0.0, 120.0, size=n_parts)
    # Accumulate station-level failure probability contributions
    failure_prob = np.full(n_parts, 0.0025, dtype=np.float64)  # non-station random base rate (0.25%)

    # Indices into the 26-week window (pastWeeks[18..43] of PAST_WEEKS=44):
    # - L2_S18 Shift A spike at pastWeeks[38..39] -> week_idx 20, 21; elevated week_idx 22..25
    # - L2_S32 Shift B TORQUE_LOW spike at pastWeeks[42..43] -> week_idx 24, 25
    # - Past CAPAs inside [18..43]: L2_S27 (idx 0), L3_S38 (idx 2), L3_S42 (idx 4), L3_S46 (idx 6), L3_S50 (idx 8)
    past_spike_week_idx = {
        "L2_S27": 0,
        "L3_S38": 2,
        "L3_S42": 4,
        "L3_S46": 6,
        "L3_S50": 8,
    }

    for line_name in ("L1", "L2", "L3"):
        line_mask = part_lines == line_name
        stations = LINE_STATIONS[line_name]
        max_vol = float(max(v for _, v in stations))

        line_time = base_time[line_mask].copy()
        line_indices = np.flatnonzero(line_mask)

        for st, vol in stations:
            visit_p = min(1.0, float(vol) / max_vol)
            visited_local = rng.random(len(line_indices)) < visit_p
            v_idx = line_indices[visited_local]
            n_v = len(v_idx)
            if n_v == 0:
                continue

            # Advance travel + dwell timestamps
            t_in = line_time[visited_local] + rng.uniform(0.05, 0.25, size=n_v)
            dwell = rng.normal(0.08, 0.015, size=n_v).clip(0.02, 0.30)  # hours (~5 min)

            # Generate normal measurements
            specs = STATION_SPECS[st]
            meas = {}
            for suffix, mean, std in specs:
                meas[suffix] = rng.normal(mean, std, size=n_v)

            w_v = part_weeks_idx[v_idx]
            s_v = part_shifts[v_idx]

            # Normal minor station failure noise (~0.0002 per station visit)
            st_fail = np.full(n_v, 0.0002, dtype=np.float64)

            if st == "L2_S32":
                # Story real cause: low torque (F1 < 22.5 N*m) + lower angle (F2) + slightly longer cycle (F3)
                # Baseline low-torque fault rate 2.0% across all weeks/shifts,
                # spiking to 18.0% on Shift B in the last two full weeks (idx 24, 25).
                low_torque_p = np.full(n_v, 0.020, dtype=np.float64)
                spike_mask = (s_v == "B") & (w_v >= n_weeks - 2)
                low_torque_p[spike_mask] = 0.180
                is_low_torque = rng.random(n_v) < low_torque_p
                n_bad = int(is_low_torque.sum())
                if n_bad > 0:
                    # Overlapping distribution around 19.2 +- 2.2 N*m so model must work
                    meas["F1"][is_low_torque] = rng.normal(19.2, 2.2, size=n_bad)
                    meas["F2"][is_low_torque] = rng.normal(148.0, 14.0, size=n_bad)
                    meas["F3"][is_low_torque] += rng.uniform(0.4, 1.4, size=n_bad)
                    dwell[is_low_torque] += rng.uniform(0.02, 0.06, size=n_bad)
                # Probability rises smoothly as torque drops below 22.5 N*m
                torque_deficit = np.clip(22.5 - meas["F1"], 0.0, 10.0)
                st_fail += 0.75 * (1.0 / (1.0 + np.exp(-(torque_deficit - 2.0) * 1.4))) * (torque_deficit > 0.3)

            elif st == "L2_S18":
                # Weaker separate cause: unseated/missing clip (lower force F1, higher flush gap F3)
                clip_p = np.full(n_v, 0.008, dtype=np.float64)
                spike_18 = (s_v == "A") & np.isin(w_v, [n_weeks - 6, n_weeks - 5])
                post_18 = (s_v == "A") & (w_v >= n_weeks - 4)
                clip_p[spike_18] = 0.060
                clip_p[post_18] = 0.025
                is_bad_clip = rng.random(n_v) < clip_p
                n_bad = int(is_bad_clip.sum())
                if n_bad > 0:
                    meas["F1"][is_bad_clip] = rng.normal(34.0, 3.8, size=n_bad)
                    meas["F3"][is_bad_clip] = rng.normal(0.68, 0.14, size=n_bad)
                force_deficit = np.clip(38.0 - meas["F1"], 0.0, 15.0)
                st_fail += 0.55 * (1.0 / (1.0 + np.exp(-(force_deficit - 2.8) * 1.1))) * (force_deficit > 0.5)

            elif st in past_spike_week_idx:
                # Historical CAPAs early in the window that were fixed and stayed low afterward
                sp = past_spike_week_idx[st]
                hist_p = np.full(n_v, 0.0005, dtype=np.float64)
                hist_p[np.isin(w_v, [sp, sp + 1])] = 0.020
                is_hist = rng.random(n_v) < hist_p
                n_bad = int(is_hist.sum())
                if n_bad > 0:
                    meas["F1"][is_hist] += rng.normal(3.2 * specs[0][2], specs[0][2], size=n_bad)
                st_fail += np.where(is_hist, 0.35, 0.0)

            for suffix, _, _ in specs:
                data[f"{st}_{suffix}"][v_idx] = meas[suffix].astype(np.float32)

            t_out = t_in + dwell
            data[f"{st}_D1"][v_idx] = t_in.astype(np.float32)
            data[f"{st}_D2"][v_idx] = t_out.astype(np.float32)
            line_time[visited_local] = t_out

            # Combine independent hazard: 1 - (1 - p)*(1 - st_fail)
            failure_prob[v_idx] = 1.0 - (1.0 - failure_prob[v_idx]) * (1.0 - np.clip(st_fail, 0.0, 0.92))

    # Draw final QC binary outcome
    data["Response"] = (rng.random(n_parts) < np.clip(failure_prob, 0.0, 0.95)).astype(np.int8)
    return pd.DataFrame(data)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate synthetic ClosedLoop demo parts CSV.")
    parser.add_argument("--out", default="ml/data/demo_parts.parquet", help="Output path (.parquet or .csv)")
    parser.add_argument("--n-parts", type=int, default=200_000)
    parser.add_argument("--n-weeks", type=int, default=26)
    parser.add_argument("--today", default="2026-12-16")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df = generate_parts(n_parts=args.n_parts, n_weeks=args.n_weeks, today_iso=args.today, seed=args.seed)
    if out_path.suffix == ".parquet":
        df.to_parquet(out_path, index=False)
    else:
        df.to_csv(out_path, index=False)
    print(f"Generated {len(df):,} parts, {int(df['Response'].sum()):,} failures ({df['Response'].mean():.4%}) -> {out_path}")


if __name__ == "__main__":
    main()
