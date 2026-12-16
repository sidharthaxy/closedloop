"""Tests for ml/retrain.py on ml/samples/parts_sample.csv (about 12 s per training run)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ML = Path(__file__).resolve().parent.parent
SAMPLE = ML / "samples" / "parts_sample.csv"
COLUMNS = ["station_code", "shap_share", "model_mcc", "rows_scored", "trained_from", "trained_to"]


def run(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(ML / "retrain.py"), *args], capture_output=True, text=True, timeout=600)


def data_dir(tmp: Path, name: str, df: pd.DataFrame) -> Path:
    d = tmp / name
    d.mkdir()
    df.to_csv(d / "parts.csv", index=False)
    return d


@pytest.fixture(scope="module")
def sample() -> pd.DataFrame:
    return pd.read_csv(SAMPLE, dtype={"part_id": str, "week_start": str, "shift": str})


@pytest.fixture(scope="module")
def first_run(tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("first")
    r = run("--data", str(SAMPLE.parent), "--out", str(out))
    assert r.returncode == 0, r.stderr
    assert "Decision: PROMOTE" in r.stdout
    return out


def test_writes_valid_output(first_run: Path) -> None:
    scores = pd.read_csv(first_run / "ml_station_scores.csv")
    assert list(scores.columns) == COLUMNS
    assert all(re.fullmatch(r"L\d+_S\d+", c) for c in scores["station_code"])
    assert scores["station_code"].is_unique and len(scores) == 25
    assert scores["shap_share"].between(0, 1).all()
    assert abs(scores["shap_share"].sum() - 1) <= 0.001
    assert scores["model_mcc"].nunique() == 1
    assert scores["shap_share"].is_monotonic_decreasing
    assert set(scores["trained_from"]) == {"2026-06-15"} and set(scores["trained_to"]) == {"2026-12-07"}
    assert (first_run / "model.txt").stat().st_size > 0
    card = json.loads((first_run / "model_card.json").read_text())
    assert card["version"] == 1 and card["decision"] == "PROMOTE" and card["old_mcc"] is None
    assert card["rows"] == 5000 and card["weeks"]["count"] == 26
    assert card["model_mcc"] == pytest.approx(scores["model_mcc"].iloc[0], abs=1e-6)
    assert 0 < card["threshold"] < 1


def test_dry_run_writes_nothing(tmp_path: Path) -> None:
    out = tmp_path / "out"
    r = run("--data", str(SAMPLE.parent), "--out", str(out), "--dry-run")
    assert r.returncode == 0, r.stderr
    assert "nothing written" in r.stdout and not out.exists()


@pytest.mark.parametrize(
    "change, message",
    [
        (lambda df: df.drop(columns=["fail"]), "missing the column(s) fail"),
        (lambda df: df.assign(fail=df["fail"].where(df.index != 3, 2)), "fail must be 0 or 1"),
        (lambda df: df.assign(week_start=df["week_start"].where(df.index != 5, "2026-12-08")), "must be a Monday"),
        (lambda df: df.assign(week_start=df["week_start"].where(df.index != 5, "8 Dec")), "must be a date YYYY-MM-DD"),
        (lambda df: df.assign(part_id=df["part_id"].where(df.index != 7, df["part_id"].iloc[0])), "part_id must be unique"),
        (lambda df: df[["part_id", "week_start", "shift", "fail"]], "No measurement columns"),
    ],
)
def test_refuses_bad_input(tmp_path: Path, sample: pd.DataFrame, change, message: str) -> None:
    out = tmp_path / "out"
    r = run("--data", str(data_dir(tmp_path, "bad", change(sample.copy()))), "--out", str(out))
    assert r.returncode == 2
    assert message in r.stderr
    assert not out.exists()


def test_reports_new_and_missing_stations(tmp_path: Path, sample: pd.DataFrame, first_run: Path) -> None:
    df = sample.drop(columns=[c for c in sample.columns if c.startswith("L1_S20_")]).copy()
    df = df.assign(L4_S1_F1=np.where(df.index % 2 == 0, 1.0, np.nan))
    r = run("--data", str(data_dir(tmp_path, "stations", df)), "--current", str(first_run / "ml_station_scores.csv"), "--dry-run")
    assert r.returncode == 0, r.stderr
    assert "new L4_S1; missing L1_S20" in r.stdout


def test_keeps_champion_when_challenger_is_worse(tmp_path: Path, sample: pd.DataFrame, first_run: Path) -> None:
    # The challenger learns from labels shuffled everywhere except the 4 comparison weeks, so it has no
    # real signal; the champion (trained on the real labels) must stay and no new scores are written.
    current = tmp_path / "current"
    shutil.copytree(first_run, current)
    df = sample.copy()
    early = df["week_start"] < "2026-11-16"
    df.loc[early, "fail"] = np.random.default_rng(0).permutation(df.loc[early, "fail"].to_numpy())
    out = tmp_path / "out"
    r = run("--data", str(data_dir(tmp_path, "worse", df)), "--current", str(current / "ml_station_scores.csv"), "--out", str(out))
    assert r.returncode == 0, r.stderr
    assert "Decision: KEEP" in r.stdout
    card = json.loads((out / "model_card.json").read_text())
    assert card["decision"] == "KEEP" and card["new_mcc"] < card["old_mcc"]
    assert card["version"] == 1
    assert not (out / "ml_station_scores.csv").exists() and not (out / "model.txt").exists()


def test_force_replaces_the_champion(tmp_path: Path, sample: pd.DataFrame, first_run: Path) -> None:
    current = tmp_path / "current"
    shutil.copytree(first_run, current)
    out = tmp_path / "out"
    r = run("--data", str(SAMPLE.parent), "--current", str(current / "ml_station_scores.csv"), "--out", str(out), "--force")
    assert r.returncode == 0, r.stderr
    card = json.loads((out / "model_card.json").read_text())
    assert card["decision"] == "PROMOTE" and card["version"] == 2
    assert (out / "ml_station_scores.csv").exists()
