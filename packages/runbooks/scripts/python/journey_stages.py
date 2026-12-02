"""Assign analytics events to user journey stages for the explorer, from journey_stages.yaml.

The rules file is the single place the mapping is declared; see its header for the rule
vocabulary. Questions carry their own `stages:` in monitored_events.yaml and are not
assigned here.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

RULES = Path(__file__).resolve().parent / "journey_stages.yaml"
LIVE = frozenset({"active", "dormant", "instrumented_never_observed"})


def load_rules(path: Path = RULES) -> dict:
    doc = yaml.safe_load(Path(path).read_text())
    keys = [s["key"] for s in doc["stages"]]
    if len(set(keys)) != len(keys):
        raise ValueError(f"duplicate stage key in {path}")
    if sum(1 for s in doc["stages"] if s.get("fallback")) > 1:
        raise ValueError(f"more than one fallback stage in {path}")
    return doc


def headline_events(stage: dict, events: list[dict]) -> list[str]:
    """Explicit headline names first, then every event a listed metric currently counts."""
    names = list(stage.get("headline") or [])
    metrics = set(stage.get("metrics") or [])
    for e in events:
        legs = e.get("okr_metrics") or []
        if any(m["metric"] in metrics and not m.get("historical") for m in legs):
            if e["display_name"] not in names:
                names.append(e["display_name"])
    return names


def _claims(stage: dict, name: str, area: str) -> bool:
    if name in (stage.get("exclude") or []):
        return False
    return (
        area in (stage.get("areas") or [])
        or name in (stage.get("events") or [])
        or any(re.search(p, name) for p in stage.get("match") or [])
    )


def assign(events: list[dict], rules: dict | None = None) -> tuple[dict[str, list[str]], list[dict]]:
    """Return ({event_type: [stage keys]}, stage definitions for the page).

    An event outside LIVE, or matching an `automated` pattern and not a headline, maps to [].
    """
    rules = rules or load_rules()
    stages = rules["stages"]
    automated = [re.compile(p) for p in rules.get("automated") or []]
    heads = {s["key"]: headline_events(s, events) for s in stages}
    any_head = {n for names in heads.values() for n in names}
    fallback = next((s["key"] for s in stages if s.get("fallback")), None)

    out: dict[str, list[str]] = {}
    for e in events:
        name, area = e["display_name"], e.get("area", "")
        if e.get("status") not in LIVE:
            out[e["event_type"]] = []
            continue
        if name not in any_head and any(p.search(name) for p in automated):
            out[e["event_type"]] = []
            continue
        got = [s["key"] for s in stages if name in heads[s["key"]] or _claims(s, name, area)]
        if not got and fallback:
            got = [fallback]
        out[e["event_type"]] = got

    defs = [
        {"key": s["key"], "label": s["label"], "intro": " ".join(str(s.get("intro", "")).split()),
         "headline": heads[s["key"]]}
        for s in stages
    ]
    return out, defs
