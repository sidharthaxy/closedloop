"""Self-checks for ML outputs in ml/ before committing on branch ml."""

from __future__ import annotations

import csv
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ML_DIR = ROOT / "ml"
FACTORY_JS = ROOT / "src" / "demo" / "factory.js"

STATION_RE = re.compile(r"^L\d+_S\d+$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

EXPECTED_STATION_COLS = [
    "station_code",
    "shap_share",
    "model_mcc",
    "rows_scored",
    "trained_from",
    "trained_to",
]
EXPECTED_PART_COLS = ["part_id", "station_code", "week_start", "risk"]


def load_factory_stations() -> set[str]:
    text = FACTORY_JS.read_text(encoding="utf-8")
    return set(re.findall(r"'(L\d+_S\d+)'", text))


def is_valid_monday(s: str) -> bool:
    if not DATE_RE.match(s):
        return False
    try:
        return date.fromisoformat(s).weekday() == 0
    except ValueError:
        return False


def main() -> int:
    factory_stations = load_factory_stations()
    checks: list[tuple[str, bool, str]] = []

    station_csv = ML_DIR / "ml_station_scores.csv"
    part_csv = ML_DIR / "ml_part_scores.csv"
    secom_json = ML_DIR / "secom_results.json"
    secom_csv = ML_DIR / "secom_top_sensors.csv"

    # 1. Check ml_station_scores.csv
    if not station_csv.exists():
        checks.append(("ml_station_scores.csv exists", False, "File missing"))
    else:
        with station_csv.open(newline="", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            cols = reader.fieldnames or []
            rows = list(reader)

        checks.append((
            "ml_station_scores.csv exact 6 columns",
            cols == EXPECTED_STATION_COLS,
            f"cols={cols}",
        ))
        codes = [r["station_code"] for r in rows]
        regex_ok = len(rows) > 0 and all(STATION_RE.match(c) for c in codes)
        factory_ok = len(rows) > 0 and all(c in factory_stations for c in codes)
        unique_ok = len(codes) == len(set(codes))
        checks.append(("station_code matches ^L\\d+_S\\d+$", regex_ok, f"{len(codes)} rows"))
        checks.append(("station_code all exist in factory.js", factory_ok, f"unknown={set(codes) - factory_stations}"))
        checks.append(("station_code unique (no duplicates)", unique_ok, f"unique={len(set(codes))}/{len(codes)}"))

        shares = [float(r["shap_share"]) for r in rows]
        shares_range_ok = len(shares) > 0 and all(0.0 <= s <= 1.0 for s in shares)
        shares_sum = sum(shares)
        shares_sum_ok = abs(shares_sum - 1.0) <= 0.001
        checks.append(("shap_share in [0, 1]", shares_range_ok, f"min={min(shares):.6f}, max={max(shares):.6f}"))
        checks.append(("shap_share sums to 1.0 (+-0.001)", shares_sum_ok, f"sum={shares_sum:.6f}"))

        mccs = {r["model_mcc"] for r in rows}
        dates_ok = len(rows) > 0 and all(
            is_valid_monday(r["trained_from"]) and is_valid_monday(r["trained_to"]) for r in rows
        )
        checks.append(("single constant model_mcc", len(mccs) == 1, f"value={next(iter(mccs), None)}"))
        checks.append(("trained_from/to valid YYYY-MM-DD Mondays", dates_ok, f"{rows[0]['trained_from']}..{rows[0]['trained_to']}"))

    # 2. Check ml_part_scores.csv
    if not part_csv.exists():
        checks.append(("ml_part_scores.csv exists", False, "File missing"))
    else:
        with part_csv.open(newline="", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            cols = reader.fieldnames or []
            rows = list(reader)

        checks.append(("ml_part_scores.csv exact columns", cols == EXPECTED_PART_COLS, f"cols={cols}"))
        checks.append(("ml_part_scores.csv has 2,000 rows", len(rows) == 2000, f"rows={len(rows)}"))

        pids = [r["part_id"] for r in rows]
        risks = [float(r["risk"]) for r in rows]
        st_ok = len(rows) > 0 and all(r["station_code"] in factory_stations for r in rows)
        wk_ok = len(rows) > 0 and all(is_valid_monday(r["week_start"]) for r in rows)
        checks.append(("part_id unique", len(pids) == len(set(pids)), f"unique={len(set(pids))}/{len(pids)}"))
        checks.append(("risk in [0, 1]", len(risks) > 0 and all(0.0 <= v <= 1.0 for v in risks), f"min={min(risks):.4f}, max={max(risks):.4f}"))
        checks.append(("part station_code in factory.js", st_ok, f"checked {len(rows)} rows"))
        checks.append(("part week_start valid Mondays", wk_ok, f"sample={rows[0]['week_start'] if rows else ''}"))

    # 3. Check SECOM artifacts
    checks.append(("secom_results.json valid JSON", secom_json.exists() and bool(json.loads(secom_json.read_text())), "present" if secom_json.exists() else "missing"))
    checks.append(("secom_top_sensors.csv exists", secom_csv.exists(), "present" if secom_csv.exists() else "missing"))

    print(f"{'Check':<48} | {'Status':<6} | Details")
    print("-" * 92)
    all_ok = True
    for name, ok, detail in checks:
        status = "PASS" if ok else "FAIL"
        if not ok:
            all_ok = False
        print(f"{name:<48} | {status:<6} | {detail}")

    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
