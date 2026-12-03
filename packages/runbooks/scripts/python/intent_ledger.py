"""Read the `intents:` ledger in monitored_events.yaml for scheduled governance (DATA-2884).

The TypeScript guard (scripts/analytics-governance/) requires a row for every event change
and validates the rows a PR adds; this module only reads what merged. The ledger is an
inbox: triage writes each row's status into Amplitude Govern through event-metadata, then
deletes it, so a row older than INBOX_STALE_DAYS has not been synced.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import date
from pathlib import Path

import yaml

WATCHLIST = Path(__file__).resolve().parent / "monitored_events.yaml"

# The kinds that say the old activity stopped on purpose. moved and relocated say it still
# fires elsewhere, so a drop on them is still a drop; added and changed say nothing about
# the event going quiet.
RETIRING_KINDS = frozenset({"retire_activity", "successor"})
INBOX_STALE_DAYS = 30


def _as_date(value: object) -> date | None:
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return None


def load_rows(path: Path = WATCHLIST) -> list[dict]:
    doc = yaml.safe_load(path.read_text()) or {}
    rows = doc.get("intents") if isinstance(doc, Mapping) else None
    return [dict(r) for r in rows or [] if isinstance(r, Mapping) and r.get("event")]


def latest_by_event(rows: Iterable[Mapping]) -> dict[str, dict]:
    """Each event's newest row; on a date tie the later line wins, as it was appended later."""
    out: dict[str, dict] = {}
    for row in rows:
        event = str(row["event"])
        current = out.get(event)
        row_date, current_date = _as_date(row.get("date")), _as_date((current or {}).get("date"))
        if current is None or (row_date or date.min) >= (current_date or date.min):
            out[event] = dict(row)
    return out


def intended_retirement(row: Mapping | None, gpmeta: Mapping | None) -> dict | None:
    """Why a quiet event is quiet on purpose, or None. The ledger row is checked first,
    because it is newer than Govern until triage syncs it; after the sync the row is gone
    and Govern's not-in-use status carries the same fact."""
    if row and row.get("intent") in RETIRING_KINDS:
        return {
            "source": "ledger",
            "kind": row["intent"],
            "reason": row.get("reason") or "",
            "date": str(row.get("date") or ""),
            "successor": row.get("successor"),
        }
    if row:
        return None
    if gpmeta and gpmeta.get("intent") == "not_in_use":
        # supersession also reads "original" or "supersedes <event>"; only "superseded by"
        # says this event was replaced.
        sup = (gpmeta.get("supersession") or "").strip()
        is_successor = sup.lower().startswith("superseded by")
        return {
            "source": "govern",
            "kind": "successor" if is_successor else "retire_activity",
            "reason": sup if is_successor else "declared not in use",
            "date": gpmeta.get("intent_date") or "",
            "successor": None,
        }
    return None


def inbox(rows: Iterable[Mapping], today: date) -> dict:
    """Rows waiting for triage to sync them to Govern and delete them."""
    rows = list(rows)
    stale = sorted(
        (str(r["event"]), str(r.get("intent") or ""), str(r.get("date") or ""))
        for r in rows
        if (d := _as_date(r.get("date"))) is not None and (today - d).days > INBOX_STALE_DAYS
    )
    return {"waiting": len(rows), "stale": [
        {"event": e, "intent": k, "date": d} for e, k, d in stale]}
