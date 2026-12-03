"""The `behaviors:` key of monitored_events.yaml: what we are trying to measure (DATA-2316).

A behavior is a question plus the surfaces where it happens plus the event instrumenting each
surface. Validation fails the run loudly rather than degrading to empty coverage: silent
degradation is what made divergence() inert for a month, and a registry that quietly reports
zero surfaces would report perfect health.
"""

from __future__ import annotations

from datetime import date
from pathlib import Path

import yaml

import sem_anchors
from analytics_event_health import WATCHLIST, load_watchlist

BEHAVIOR_FIELDS = frozenset({
    "id", "question", "question_ref", "answers", "product", "metric", "surfaces",
    "superseded", "headline", "caveats", "asked_by", "review", "stages",
})
SURFACE_FIELDS = frozenset({"path", "label", "instrumented_by", "page_path"})
PRODUCTS = frozenset({"win", "serve", "both"})
# The user journey dashboard's stages. The explorer groups questions and events by them.
STAGES = ("acquisition", "activation", "retention", "revenue", "referral", "results")


def load_behaviors(path: Path = WATCHLIST) -> list[dict]:
    """Absent key or absent file -> [], so the surface can land before any behavior exists."""
    path = Path(path)
    if not path.exists():
        return []
    doc = yaml.safe_load(path.read_text()) or {}
    return [row for row in (doc.get("behaviors", []) or []) if row.get("id")]


def instrumenting_events(behavior: dict) -> list[str]:
    """An explicit null instrumented_by means the surface is known-uninstrumented, which is
    how partial coverage is declared. It is a fact, not an absence to be filled in."""
    return [s["instrumented_by"] for s in behavior.get("surfaces") or [] if s.get("instrumented_by")]


def metric_list(behavior: dict) -> list[str]:
    """The semantic-layer metric name(s) this behavior answers. A pointer, never a
    definition: the metric's events live in gp-data-platform's anchored_on."""
    metric = behavior.get("metric")
    if not metric:
        return []
    return [str(v) for v in metric] if isinstance(metric, list) else [str(metric)]


def surface_key(surface: dict) -> str | None:
    """The key the monitor watches this surface under. Delegates to
    ``sem_anchors.Leg.registry_key`` rather than restating the format, so a page_path
    surface and a path-qualified leg cannot drift apart."""
    name = surface.get("instrumented_by")
    if not name:
        return None
    return sem_anchors.Leg(name, surface.get("page_path")).registry_key


def _parse_date(value) -> date | None:
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None


def validate_behaviors(
    behaviors: list[dict],
    *,
    catalog_event_types: set[str],
    watchlist_events: list[str],
    today: date | None = None,
) -> list[str]:
    """Return every problem found, so one run names all of them rather than one per fix cycle.

    Rule 8 is a hard failure and not a warning: during migration `events:` and `behaviors:`
    coexist, and a duplicated anchor is the one place they can silently contradict each other.
    """
    today = today or date.today()
    errors: list[str] = []
    seen_ids: set[str] = set()
    seen_refs: dict[str, str] = {}
    watchlist = set(watchlist_events)

    for b in behaviors:
        bid = b.get("id", "<missing id>")

        for field in sorted(set(b) - BEHAVIOR_FIELDS):
            errors.append(f"{bid}: unknown field {field!r}")

        if bid in seen_ids:
            errors.append(f"{bid}: duplicate id")
        seen_ids.add(bid)

        ref = b.get("question_ref")
        if ref:
            if ref in seen_refs and seen_refs[ref] != bid:
                errors.append(f"{bid}: duplicate question_ref {ref!r}, also on {seen_refs[ref]}")
            seen_refs.setdefault(ref, bid)

        surfaces = b.get("surfaces") or []
        # A behavior carrying a question_ref is a filed question accepted before anyone
        # enumerated where it happens, which is legal and reads as uncovered downstream.
        # Without a ref there is no such excuse — the entry is just incomplete.
        if not surfaces and not ref:
            errors.append(f"{bid}: no surfaces declared")

        if b.get("product") not in PRODUCTS:
            errors.append(f"{bid}: product must be one of {sorted(PRODUCTS)}")

        stages = b.get("stages")
        if not isinstance(stages, list) or not stages or not set(stages) <= set(STAGES):
            errors.append(f"{bid}: stages must be a non-empty list drawn from {list(STAGES)}")

        metric = b.get("metric")
        if metric is not None:
            values = metric if isinstance(metric, list) else [metric]
            if not all(isinstance(v, str) and v for v in values):
                errors.append(f"{bid}: metric must be a non-empty string or a list of them")
            elif not surfaces:
                errors.append(f"{bid}: metric declared but the behavior has no surfaces")

        for s in surfaces:
            for field in sorted(set(s) - SURFACE_FIELDS):
                errors.append(f"{bid}: surface has unknown field {field!r}")
            if not s.get("path"):
                errors.append(f"{bid}: surface missing path")
            if not s.get("label"):
                errors.append(f"{bid}: surface {s.get('path')} missing label")
            if "instrumented_by" not in s:
                errors.append(
                    f"{bid}: surface {s.get('path')} must set instrumented_by "
                    "(use null to declare it uninstrumented)"
                )
            # An empty string would silently read as a declared gap downstream; only an
            # explicit null carries that intent.
            elif s["instrumented_by"] == "":
                errors.append(
                    f"{bid}: surface {s.get('path')} has an empty instrumented_by "
                    "(use null to declare it uninstrumented)"
                )
            name = s.get("instrumented_by")
            if name and name not in catalog_event_types:
                errors.append(f"{bid}: instrumented_by {name!r} is not in the Amplitude catalog")
            if name and name in watchlist:
                errors.append(
                    f"{bid}: {name!r} already migrated to a behavior; delete its events: row"
                )
            page_path = s.get("page_path")
            if page_path is not None and not (isinstance(page_path, str) and page_path.startswith("/")):
                errors.append(f"{bid}: surface {s.get('label')} page_path needs a leading slash")

        review = b.get("review") or {}
        last = _parse_date(review.get("last_reviewed"))
        if last is None:
            errors.append(f"{bid}: review.last_reviewed missing or not an ISO date")
        elif last > today:
            errors.append(f"{bid}: review.last_reviewed is in the future")
        if not review.get("reviewed_by"):
            errors.append(f"{bid}: review.reviewed_by missing")
        if not isinstance(review.get("interval_days"), int):
            errors.append(f"{bid}: review.interval_days must be an int")

    return errors


def load_validated_behaviors(path: Path = WATCHLIST) -> list[dict]:
    """The entry point for the explorer's questions layer, so the registry's rules bind the
    scheduled loop and not just the test suite. Raises on any error rather than degrading to
    partial coverage. event_state_assembler.assemble deliberately stays on load_behaviors: its
    event rows must survive a corrupt registry (blank questions column), while the explorer
    snapshot still fails its step loudly.

    catalog_event_types is the set of names the registry itself uses, not the live Amplitude
    catalog: an instrumented-but-not-yet-ingested event (as `Door Knocking - List Created` was after PR #1220)
    is legitimate and would turn rule 3 red on the first scheduled run. Checking instrumented_by
    against the live catalog is deferred to DATA-2302.
    """
    behaviors = load_behaviors(path)
    _, watchlist_events, _ = load_watchlist(Path(path))
    named = {n for b in behaviors for n in instrumenting_events(b)}
    errors = validate_behaviors(
        behaviors, catalog_event_types=named, watchlist_events=watchlist_events
    )
    if errors:
        raise ValueError("invalid behavior registry:\n" + "\n".join(errors))
    return behaviors
