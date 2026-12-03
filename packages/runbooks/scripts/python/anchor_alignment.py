"""Compare omni's behavior registry against the semantic layer's declared legs.

Two directions, one loop. The definition flows down: a metric's events are whatever
gp-data-platform's anchored_on says, and nothing here overrides that. Evidence flows up:
omni is where a product change shows first, and when a declared leg dies while a behavior
already names its successor, the only correct output is a recommendation upstream.

Each finding carries a case that says who is behind:
  1  omni is behind the declaration        -> edit monitored_events.yaml
  2  the declaration is behind the product -> draft an anchored_on change for gp-data-platform
  3  the two disagree on scope             -> a human decides, then case 1 or 2

A reviewer's dismissal, recorded in `dismissed:` with the metric name, silences the
case 2 or case 3 finding it names; case 1 has no dismiss.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import yaml

import sem_anchors
from behavior_registry import metric_list, surface_key

_LIVE = frozenset({"active"})
_DEAD = frozenset({"retired", "dormant"})
LIVE_WINDOW_DAYS = 30


def _live(key: str, records_by_type, series, today) -> bool:
    """A bare event is live when health called it active. A qualified leg has no catalog
    record, so its own weekly rows are the only honest source."""
    if sem_anchors.is_qualified_key(key):
        cutoff = today - timedelta(days=LIVE_WINDOW_DAYS)
        return any(n > 0 for week_start, n in series.get(key, ()) if week_start >= cutoff)
    return (records_by_type.get(key) or {}).get("status") in _LIVE


def _dead_leg_evidence(leg, records_by_type, code, latches, series, today) -> dict | None:
    # A qualified leg is judged from its own weekly rows: the whole event's record reads
    # active whenever any other page — or any excluded property value — still fires it,
    # which would hide a dead slice. That is how the outreach terminal read healthy for
    # weeks after the in-product send died and only the self-report path was left.
    retired = (code.get(leg.event) or {}).get("retired_date") or None
    latched = bool((latches.get(leg.key) or {}).get("latched"))
    if leg.qualified:
        # Judged from its own rows, not the whole event's catalog record: a retired_date
        # on the event does not make a still-firing slice dead. Only a latch, or rows
        # that are missing or gone quiet, can.
        rows = series.get(leg.key, ())
        if not latched and (
                not rows or _live(leg.key, records_by_type, series, today)):
            return None
        # The last week the slice fired is the date the historical era should carry.
        last_seen = max((week_start for week_start, n in rows if n > 0), default=None)
        return {
            "retired_date": retired,
            "latched": latched,
            "latched_since": (latches.get(leg.key) or {}).get("since"),
            "status": None,
            "last_seen_date": last_seen,
            "call_site_count": None,
        }
    rec = records_by_type.get(leg.event) or {}
    if not retired and not latched and rec.get("status") not in _DEAD:
        return None
    return {
        "retired_date": retired,
        "latched": latched,
        "latched_since": (latches.get(leg.key) or {}).get("since"),
        "status": rec.get("status"),
        "last_seen_date": rec.get("last_seen_date"),
        "call_site_count": rec.get("call_site_count"),
    }


def _finding(case, kind, *, metric, headline, behavior_id=None, surface_label=None,
             event_key="", suggested="", evidence=None) -> dict:
    return {
        "case": case, "kind": kind, "behavior_id": behavior_id, "metric": metric,
        "surface_label": surface_label, "event_key": event_key, "suggested": suggested,
        "evidence": evidence or {}, "headline": headline,
    }


def load_dismissals(path: Path) -> list[dict]:
    """Queue C dismissals: the `dismissed:` rows that name a metric. Queue B rows have no
    metric and are the proposal queue's business."""
    path = Path(path)
    if not path.exists():
        return []
    doc = yaml.safe_load(path.read_text()) or {}
    return [
        row for row in (doc.get("dismissed") or [])
        if isinstance(row, Mapping) and row.get("event") and row.get("metric") and not row.get("intent_file")
    ]


_INTENT_ACTIONS = {
    "retire_activity": "remove this leg from anchored_on",
    "successor": "replace this leg with {successor}",
    "relocated": "keep the leg; check any path: qualifier against {route}",
    "not_a_change": "no anchored_on change; review it as a possible guard false positive",
}


def intent_findings(
    watchlist_path: Path, anchors: Mapping[str, Sequence[Any]], *, intent_dir: Path | None = None,
) -> list[dict]:
    """Intent rows written to clear a pre-merge guard block (DATA-2432). Each is a decision
    already taken in omni that the semantic layer has not caught up with, which is case 2.
    Once the metric stops watching the event (no leg, or only a historical one, which the
    guard does not watch either), the row has done its job.

    A row with no metric is a dead-listing false positive a PR reported, not a metric
    change, so it is skipped here; the triage skill reviews those as guard bugs. A moved row
    is a refactor the guard already checked against the code, so it is skipped too."""
    if not anchors:
        # Same as align(): without the declaration nothing can be compared, and the
        # monitor already reports the read failure in red.
        return []
    path = Path(watchlist_path)
    if not path.exists():
        return []
    doc = yaml.safe_load(path.read_text()) or {}
    rows = [(row, None) for row in doc.get("intents") or []]
    file_dismissals = {
        (row.get("intent_file"), row.get("metric"), row.get("event"))
        for row in doc.get("dismissed") or []
        if isinstance(row, Mapping) and row.get("intent_file")
    }
    if intent_dir is not None:
        for record_path in sorted(intent_dir.glob("*.yaml")):
            if record_path.is_symlink() or not record_path.is_file():
                continue
            record = yaml.safe_load(record_path.read_text())
            if not isinstance(record, Mapping) or record.get("intent") not in _INTENT_ACTIONS:
                continue
            metrics = record.get("metrics") or [record.get("metric")]
            rows.extend(({**record, "metric": metric}, record_path.name) for metric in metrics)
    out = []
    for row, record_name in rows:
        if not isinstance(row, Mapping) or not row.get("metric") or row.get("intent") == "moved":
            continue
        metric, event = str(row.get("metric")), str(row.get("event"))
        watched = [leg for leg in anchors.get(metric, []) if leg.watched and leg.event == event]
        if record_name is not None:
            if (record_name, metric, event) in file_dismissals or row.get("intent") == "not_a_change":
                continue
            paths = {leg.path for leg in watched if leg.path}
            if row.get("intent") == "relocated" and (not paths or row.get("route") in paths):
                continue
        if not watched:
            if record_name is not None:
                continue
            out.append(_finding(1, "intent_row_resolved", metric=metric, event_key=event,
                                headline=f"'{metric}' no longer watches {event}, so its intent row in "
                                         "monitored_events.yaml has done its job here. Queue F syncs it to Govern, then clears it."))
            continue
        action = _INTENT_ACTIONS.get(str(row.get("intent")), "review").format(
            successor=row.get("successor"), route=row.get("route"))
        evidence = dict(row)
        if record_name is not None:
            evidence["intent_file"] = record_name
        out.append(_finding(2, "declared_leg_changed_by_pr", metric=metric, event_key=event,
                            suggested=str(row.get("successor") or ""), evidence=evidence,
                            headline=f"A PR changed {event}, which '{metric}' counts: "
                                     f"{row.get('intent')}, \"{row.get('reason')}\" ({row.get('date')}). "
                                     f"Draft the anchored_on change: {action}."))
    return out


def align(
    behaviors: Sequence[Mapping[str, Any]],
    anchors: Mapping[str, Sequence[Any]],
    *,
    records_by_type: Mapping[str, Mapping[str, Any]],
    series: Mapping[str, Sequence[tuple[date, int]]],
    code: Mapping[str, Mapping[str, Any]],
    watchlist_events: Iterable[str],
    latches: Mapping[str, Mapping[str, Any]],
    today: date,
    dismissed: Iterable[Mapping[str, Any]] = (),
    partial_read: bool = False,
) -> list[dict]:
    """``partial_read`` says some sem file failed to read, so ``anchors`` is incomplete.
    "No sem file declares this metric" is then unknowable, and case 1 would accuse a
    correct pointer, so that one check is skipped. The read failure itself is already
    reported red through anchor_problems."""
    if not anchors:
        # No declaration was read. Comparing against nothing would report every
        # behavior; run_monitor already reports the read failure in red.
        return []
    dismissed_keys = {(str(r["metric"]), str(r["event"])) for r in dismissed}
    monitored = set(watchlist_events)
    for b in behaviors:
        for s in b.get("surfaces") or []:
            # The leg key alone. A path surface watches one slice, so adding the bare
            # event too would let a '/dashboard' surface silence an unwatched declared
            # 'Viewed' or 'Viewed[path=/home]'.
            key = surface_key(s)
            if key:
                monitored.add(key)

    findings: list[dict] = []
    # A leg is unmonitored once per metric, however many behaviors point at that metric.
    seen_unmonitored: set[tuple[str, str]] = set()
    for b in behaviors:
        bid = b.get("id")
        for metric in metric_list(b):
            legs = anchors.get(metric)
            if legs is None:
                if not partial_read:
                    findings.append(_finding(
                        1, "metric_undeclared", metric=metric, behavior_id=bid,
                        headline=(f"{bid} points at metric '{metric}', which no sem file "
                                  "declares. Fix the pointer, or the metric is not "
                                  "governed yet.")))
                continue
            live_legs = [leg for leg in legs if leg.watched]
            if not live_legs:
                continue  # anchor_problems already reports an all-historical metric
            # Registry keys, not series keys. An exclusion narrows what the metric
            # counts over one event; it does not change which call site instruments the
            # behavior, so a surface naming the bare event still matches the leg. A path
            # is the other way round: the slice IS the instrument, so it must match.
            live_keys = {leg.registry_key for leg in live_legs}
            hist_keys = {leg.registry_key for leg in legs if not leg.watched}
            surfaces = [s for s in (b.get("surfaces") or []) if surface_key(s)]
            live_undeclared = [
                s for s in surfaces
                if surface_key(s) not in live_keys and surface_key(s) not in hist_keys
                and _live(surface_key(s), records_by_type, series, today)
            ]
            undeclared_keys = {surface_key(s) for s in live_undeclared}
            consumed: set[str] = set()

            for leg in live_legs:
                evidence = _dead_leg_evidence(
                    leg, records_by_type, code, latches, series, today)
                if evidence is None or not live_undeclared:
                    continue
                # Pop, so a second dead leg pairs with the next unmatched surface rather
                # than telling the reader to replace both legs with the same event. A
                # dismissal rules out that one candidate, not the rest of the queue. A
                # chosen successor is consumed so it is not also reported as a case 3; a
                # dismissed candidate is kept out of case 3 by that same dismissal row,
                # because one dismissal means the surface is not part of the metric for
                # either case.
                successor = None
                while live_undeclared:
                    candidate = live_undeclared.pop(0)
                    if (metric, surface_key(candidate)) not in dismissed_keys:
                        successor = candidate
                        consumed.add(surface_key(candidate))
                        break
                if successor is None:
                    continue
                findings.append(_finding(
                    2, "declared_leg_dead_with_live_successor", metric=metric, behavior_id=bid,
                    surface_label=successor.get("label"), event_key=leg.key,
                    suggested=surface_key(successor), evidence=evidence,
                    headline=(f"'{metric}' still declares {leg.key}, which is no longer "
                              f"firing, while {bid} now fires {surface_key(successor)} on "
                              "the same behavior. The declaration is behind the product.")))

            for s in surfaces:
                key = surface_key(s)
                if key in hist_keys:
                    suggested = ", ".join(sorted(live_keys))
                    findings.append(_finding(
                        1, "surface_on_historical_leg", metric=metric, behavior_id=bid,
                        surface_label=s.get("label"), event_key=key, suggested=suggested,
                        headline=(f"{bid}.{s.get('label')} names {key}, which '{metric}' "
                                  f"marks historical. Point it at {suggested}.")))
                elif (key in undeclared_keys and key not in consumed
                      and (metric, key) not in dismissed_keys):
                    findings.append(_finding(
                        3, "live_instrument_not_declared", metric=metric, behavior_id=bid,
                        surface_label=s.get("label"), event_key=key,
                        headline=(f"{bid}.{s.get('label')} fires {key}, which '{metric}' "
                                  "does not declare. Either the metric should count it, or "
                                  "the behavior overclaims.")))

            for leg in live_legs:
                if leg.registry_key not in monitored:
                    if (metric, leg.registry_key) in seen_unmonitored:
                        continue
                    seen_unmonitored.add((metric, leg.registry_key))
                    findings.append(_finding(
                        1, "declared_leg_unmonitored", metric=metric, behavior_id=bid,
                        event_key=leg.registry_key, suggested=leg.registry_key,
                        headline=(f"'{metric}' declares {leg.registry_key}, but no behavior surface "
                                  "or watchlist row names it. Add it to the behavior that "
                                  "answers this metric.")))

    findings.sort(key=lambda f: (f["case"], f["metric"], f["behavior_id"] or "",
                                 f["surface_label"] or ""))
    return findings


_CASE_LABELS = (
    (1, "omni is behind the declaration"),
    (2, "the declaration is behind the product"),
    (3, "the two disagree on scope"),
)


def render_section(findings: Sequence[Mapping[str, Any]]) -> list[str]:
    if not findings:
        return []
    lines = ["", "### Registry vs semantic layer", ""]
    for case, label in _CASE_LABELS:
        rows = [f for f in findings if f["case"] == case]
        if not rows:
            continue
        lines.append(f"**Case {case}, {label}**")
        lines.extend(f"- {f['headline']}" for f in rows)
        lines.append("")
    lines.append("Triage: `/triage-instrumentation-gaps`, Queue C.")
    return lines


def slack_items(findings: Sequence[Mapping[str, Any]]) -> list[dict]:
    """Only case 2 reaches Slack: a declaration behind the product is the one shape a
    human outside this loop must hear about. Cases 1 and 3 are registry housekeeping."""
    return [
        {
            "id": "(anchor alignment)",
            "event_type": f["event_key"] or "(anchor alignment)",
            "rank": 5, "okr": f["metric"],
            "rules_tier": "yellow", "tier": "yellow",
            "headline": f["headline"],
            "action": "Run /triage-instrumentation-gaps Queue C to draft the anchored_on change.",
        }
        for f in findings if f["case"] == 2
    ]
