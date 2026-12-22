"""Build the weekly-count fixture the volume-alarm replay reads (DATA-2923).

Amplitude rows are readable only from CI, so the analytics-governance workflow runs this
on a build_replay_fixture dispatch and uploads the folder as an artifact. Counts cover
every event from WEEKLY_FROM, plus each qualified (path-sliced) leg under its leg key. The
leg set is every leg declared at any commit on main since WEEKLY_FROM, so it needs full git
history.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import subprocess
import tempfile
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import analytics_event_health as aeh
import behavior_registry as br
import sem_anchors

WEEKLY_FROM = date(2026, 1, 1)
# WEEKLY_FROM is a Thursday; bounding on its Monday keeps the oldest fixture week whole.
FIRST_WEEK_START = WEEKLY_FROM - timedelta(days=WEEKLY_FROM.weekday())
CATALOG_KEYS = (
    "event_type", "family", "is_win", "first_seen_date", "govern_description",
    "in_govern_taxonomy", "govern_product", "product_label_conflict",
)


def build_fixture_sql(since: date) -> str:
    return f"""
select event_type,
       date_trunc('week', cast(event_time as date)) as week_start,
       count(*) as n
from {aeh.STREAM_TABLE}
where cast(event_time as date) >= date '{since.isoformat()}'
  and event_type is not null
group by event_type, date_trunc('week', cast(event_time as date))
"""


def _iso(value: Any) -> str:
    day = aeh.to_date(value)
    return day.isoformat() if day else ""


def _json_value(value: Any) -> Any:
    if isinstance(value, (date, datetime)):
        return _iso(value)
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if hasattr(value, "item"):
        return value.item()
    return str(value)


def write_fixture(rows: Iterable[Mapping], catalog: Sequence[Mapping], out_dir: Path) -> None:
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ordered = sorted(
        ((r["event_type"], _iso(r["week_start"]), int(r["n"])) for r in rows),
        key=lambda r: (r[0], r[1]),
    )
    with gzip.open(out_dir / "weekly_counts.csv.gz", "wt", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["event_type", "week_start", "n"])
        writer.writerows(ordered)
    trimmed = [{k: _json_value(row.get(k)) for k in CATALOG_KEYS} for row in catalog]
    (out_dir / "catalog.json").write_text(json.dumps(trimmed, indent=2) + "\n")


def _legs_from(anchors: Mapping[str, Sequence[sem_anchors.Leg]],
               behaviors: Iterable[Mapping]) -> dict[str, sem_anchors.Leg]:
    legs = {leg.key: leg for metric in anchors.values() for leg in metric if leg.qualified}
    for behavior in behaviors:
        for surface in behavior.get("surfaces") or []:
            if surface.get("instrumented_by") and surface.get("page_path"):
                leg = sem_anchors.Leg(surface["instrumented_by"], surface["page_path"])
                legs.setdefault(leg.key, leg)
    return legs


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


_LEGS_BY_COMMIT: dict[tuple[str, str], dict[str, sem_anchors.Leg]] = {}


def _legs_at(repo: Path, sha: str, sem_paths: Sequence[str], watchlist_path: str) -> dict[str, sem_anchors.Leg]:
    cache_key = (str(repo), sha)
    if cache_key not in _LEGS_BY_COMMIT:
        def show(path: str) -> str | None:
            try:
                return _git(repo, "show", f"{sha}:{path}")
            except RuntimeError:
                return None

        texts = [t for t in (show(p) for p in sem_paths) if t is not None]
        anchors, _ = sem_anchors.parse_vendored_texts(texts)
        with tempfile.TemporaryDirectory() as tmp:
            watch_file = Path(tmp) / "watch.yaml"
            watch_file.write_text(show(watchlist_path) or "")
            behaviors = br.load_behaviors(watch_file)
        _LEGS_BY_COMMIT[cache_key] = _legs_from(anchors, behaviors)
    return _LEGS_BY_COMMIT[cache_key]


def history_legs(
    repo: Path | None = None,
    since: date = WEEKLY_FROM,
    ref: str = "origin/main",
    sem_paths: Sequence[str] | None = None,
    watchlist_path: str | None = None,
) -> list[sem_anchors.Leg]:
    """Every qualified leg declared at any commit on ref's first-parent history since `since`.

    The replay asks for the legs declared as of each past run, so today's set alone
    misses a leg that was dropped after it was watched. The leg in effect at `since` and
    the one at ref's tip are included too.
    """
    here = Path(__file__).resolve().parent
    repo = repo or here
    if _git(repo, "rev-parse", "--is-shallow-repository").strip() == "true":
        raise RuntimeError(
            "shallow clone: the replay fixture needs full history to find every leg declared "
            "since January. Check out with fetch-depth: 0."
        )
    # Pathspecs are cwd-relative, so every git call runs from the root.
    root = repo = Path(_git(repo, "rev-parse", "--show-toplevel").strip()).resolve()
    if sem_paths is None:
        sem_paths = [str((sem_anchors.VENDORED_DIR / n).relative_to(root)) for n in sem_anchors.VENDORED_NAMES]
    if watchlist_path is None:
        watchlist_path = str(aeh.WATCHLIST.relative_to(root))
    paths = [*sem_paths, watchlist_path]
    day = since.isoformat()
    in_range = _git(repo, "rev-list", "--first-parent", f"--since={day}", ref, "--", *paths).split()
    at_start = _git(repo, "rev-list", "--first-parent", "-1", f"--before={day}", ref, "--", *paths).split()
    shas = list(dict.fromkeys([_git(repo, "rev-parse", ref).strip(), *in_range, *at_start]))
    union: dict[str, sem_anchors.Leg] = {}
    for sha in shas:
        for key, leg in _legs_at(repo, sha, sem_paths, watchlist_path).items():
            union.setdefault(key, leg)
    return list(union.values())


def qualified_legs() -> list[sem_anchors.Leg]:
    return list(_legs_from(sem_anchors.load_vendored_anchors()[0], br.load_behaviors(aeh.WATCHLIST)).values())


def build(run_query: Callable[[str], Any], since: date = FIRST_WEEK_START) -> tuple[list[dict], list[dict]]:
    rows = aeh._records_from_df(run_query(build_fixture_sql(since)))
    qualified_sql = aeh.build_qualified_weekly_sql(history_legs(since=WEEKLY_FROM), since)
    if qualified_sql:
        rows += aeh._records_from_df(run_query(qualified_sql))
    return rows, aeh.fetch_catalog(run_query)


def main(argv: Sequence[str] | None = None, run_query: Callable[[str], Any] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the volume replay fixture (DATA-2923).")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    if run_query is None:
        import databricks_oauth as dbc

        run_query = dbc.run_query
    rows, catalog = build(run_query)
    write_fixture(rows, catalog, args.out)
    print(f"replay fixture: {len(rows)} weekly rows, {len(catalog)} catalog rows -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
