"""Tests for the volume replay fixture builder (DATA-2923). No network."""

from __future__ import annotations

import csv
import gzip
import json
from datetime import date
from pathlib import Path

import pandas as pd
import yaml

import analytics_event_health as aeh
import build_replay_fixture as brf

WORKFLOW = Path(__file__).resolve().parents[4] / ".github" / "workflows" / "analytics-governance.yml"
CATALOG_KEYS = {
    "event_type", "family", "is_win", "first_seen_date", "govern_description",
    "in_govern_taxonomy", "govern_product", "product_label_conflict",
}


def test_write_fixture_round_trips(tmp_path):
    rows = [
        {"event_type": "B", "week_start": date(2026, 1, 5), "n": 2},
        {"event_type": "A", "week_start": date(2026, 1, 12), "n": 7},
        {"event_type": "A", "week_start": date(2026, 1, 5), "n": 3},
    ]
    catalog = [{
        "event_type": "A", "family": "f", "is_win": True, "first_seen_date": "2026-01-01",
        "govern_description": "d", "in_govern_taxonomy": True, "govern_product": "p",
        "product_label_conflict": False, "event_count": 99, "last_seen_date": "2026-12-01",
    }]
    brf.write_fixture(rows, catalog, tmp_path)
    with gzip.open(tmp_path / "weekly_counts.csv.gz", "rt", newline="") as fh:
        got = list(csv.reader(fh))
    assert got[0] == ["event_type", "week_start", "n"]
    assert got[1:] == [["A", "2026-01-05", "3"], ["A", "2026-01-12", "7"], ["B", "2026-01-05", "2"]]
    assert set(json.loads((tmp_path / "catalog.json").read_text())[0]) == CATALOG_KEYS


def test_fixture_sql_reads_every_event_from_the_since_date():
    sql = brf.build_fixture_sql(date(2026, 1, 1))
    assert aeh.STREAM_TABLE in sql
    assert "'2026-01-01'" in sql
    assert "event_type is not null" in sql
    assert "63" not in sql


def test_main_writes_plain_and_qualified_rows(tmp_path):
    seen = []

    def run_query(sql):
        seen.append(sql)
        if "from " + aeh.CATALOG_TABLE in sql:
            return pd.DataFrame([{k: None for k in CATALOG_KEYS}])
        if "leg_key" in sql:
            return pd.DataFrame([{"event_type": "Viewed[path=/dashboard]",
                                  "week_start": pd.Timestamp("2026-01-05"), "n": 4}])
        return pd.DataFrame([{"event_type": "Viewed", "week_start": pd.Timestamp("2026-01-05"), "n": 9}])

    assert brf.main(["--out", str(tmp_path)], run_query=run_query) == 0
    with gzip.open(tmp_path / "weekly_counts.csv.gz", "rt", newline="") as fh:
        got = {r["event_type"]: r["n"] for r in csv.DictReader(fh)}
    assert got == {"Viewed": "9", "Viewed[path=/dashboard]": "4"}
    qualified = [s for s in seen if "leg_key" in s][0]
    assert "'2025-12-29'" in qualified and "date_sub(current_date(), 63)" not in qualified


def test_fixture_starts_on_the_monday_so_every_week_is_whole():
    assert brf.FIRST_WEEK_START == date(2025, 12, 29)
    seen = []
    brf.build(lambda sql: (seen.append(sql), pd.DataFrame([]))[1])
    assert seen and all("'2025-12-29'" in s for s in seen if aeh.STREAM_TABLE in s)


def test_default_qualified_window_is_unchanged():
    import sem_anchors as sa
    sql = aeh.build_qualified_weekly_sql([sa.Leg("Viewed", "/dashboard")])
    assert "date_sub(current_date(), 63)" in sql


def _steps():
    wf = yaml.safe_load(WORKFLOW.read_text())
    return wf["jobs"]["govern"]["steps"]


def test_dispatch_input_exists_and_defaults_off():
    wf = yaml.safe_load(WORKFLOW.read_text())
    spec = wf[True]["workflow_dispatch"]["inputs"]["build_replay_fixture"]
    assert spec["type"] == "boolean" and spec["default"] is False


def test_every_non_setup_step_is_skipped_when_building_the_fixture():
    setup = {"Preflight required config", "Generate app token", "Checkout main (full history)",
             "Set up uv", "Install deps", "Build replay fixture", "Upload replay fixture"}
    for step in _steps():
        if step["name"] in setup:
            continue
        cond = str(step.get("if", ""))
        assert "inputs.build_replay_fixture != true" in cond, step["name"]


def test_fixture_steps_run_only_when_building_the_fixture():
    named = {s["name"]: s for s in _steps()}
    for name in ("Build replay fixture", "Upload replay fixture"):
        assert named[name]["if"] == "inputs.build_replay_fixture == true"
    assert named["Upload replay fixture"]["with"]["name"] == "replay-fixture"


def test_fixture_runs_are_titled_and_ignored_by_the_heartbeat():
    wf = yaml.safe_load(WORKFLOW.read_text())
    assert "inputs.build_replay_fixture" in wf["run-name"]
    assert "(replay fixture)" in wf["run-name"]
    beat = (WORKFLOW.parent / "analytics-governance-heartbeat.yml").read_text()
    assert "dry run|replay fixture" in beat


def _git(repo, *args, date_iso=None):
    import os
    import subprocess
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@t"}
    if date_iso:
        env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = date_iso
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, env=env)


def _sem(*legs):
    body = "".join(f"        - {{event: {e}, path: {p}}}\n" for e, p in legs)
    return f"metrics:\n  - name: m\n    config:\n      meta:\n        anchored_on:\n{body}"


def _history_repo(tmp_path):
    repo = tmp_path / "repo"
    (repo / "sem").mkdir(parents=True)
    _git(repo, "init", "-b", "main")
    (repo / "watch.yaml").write_text("behaviors: []\n")
    (repo / "sem" / "a.yml").write_text(_sem(("Old Event", "/old")))
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "one", date_iso="2026-03-01T12:00:00")
    (repo / "sem" / "a.yml").write_text(_sem(("New Event", "/new")))
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", "two", date_iso="2026-06-01T12:00:00")
    return repo


def test_history_legs_are_the_union_of_every_commit_since_the_start(tmp_path):
    repo = _history_repo(tmp_path)
    legs = brf.history_legs(repo, date(2026, 1, 1), ref="main", sem_paths=["sem/a.yml"],
                            watchlist_path="watch.yaml")
    assert {leg.key for leg in legs} == {"Old Event[path=/old]", "New Event[path=/new]"}


def test_history_legs_include_the_leg_in_effect_at_the_start(tmp_path):
    repo = _history_repo(tmp_path)
    legs = brf.history_legs(repo, date(2026, 4, 1), ref="main", sem_paths=["sem/a.yml"],
                            watchlist_path="watch.yaml")
    assert {leg.key for leg in legs} == {"Old Event[path=/old]", "New Event[path=/new]"}


def test_history_legs_refuse_a_shallow_clone(tmp_path):
    import subprocess
    import pytest
    repo = _history_repo(tmp_path)
    clone = tmp_path / "shallow"
    subprocess.run(["git", "clone", "--depth", "1", f"file://{repo}", str(clone)], check=True,
                   capture_output=True)
    with pytest.raises(RuntimeError, match="shallow"):
        brf.history_legs(clone, date(2026, 1, 1), ref="origin/main", sem_paths=["sem/a.yml"],
                         watchlist_path="watch.yaml")


def test_build_queries_every_historical_leg(tmp_path, monkeypatch):
    import sem_anchors as sa
    monkeypatch.setattr(brf, "history_legs", lambda *a, **k: [sa.Leg("Gone", "/gone")])
    seen = []
    brf.build(lambda sql: (seen.append(sql), pd.DataFrame([]))[1])
    assert any("Gone" in s for s in seen)


def test_the_fixture_job_checks_out_full_history():
    steps = _steps()
    checkout = next(s for s in steps if s["name"] == "Checkout main (full history)")
    assert checkout["with"]["fetch-depth"] == 0


def test_history_legs_find_the_dropped_call_sheet_leg_from_a_subdirectory():
    import pytest
    import subprocess
    root = Path(__file__).resolve().parents[4]
    if subprocess.run(["git", "-C", str(root), "rev-parse", "--is-shallow-repository"],
                      capture_output=True, text=True).stdout.strip() != "false":
        pytest.skip("needs full history")
    keys = {leg.key for leg in brf.history_legs(Path(__file__).resolve().parent)}
    assert "Outreach - Phone Banking Call Sheet Downloaded[excluding product=serve]" in keys
