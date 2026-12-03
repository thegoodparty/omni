"""Read legacy and dated event intent records for scheduled governance (DATA-2884)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import date
from pathlib import Path

import yaml

WATCHLIST = Path(__file__).resolve().parent / "monitored_events.yaml"
INTENT_DIR = WATCHLIST.parents[4] / "docs" / "analytics-intents"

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


def load_rows(path: Path = WATCHLIST, *, intent_dir: Path | None = None) -> list[dict]:
    doc = yaml.safe_load(path.read_text()) or {}
    if not isinstance(doc, Mapping):
        return []
    rows = [dict(r) for r in doc.get("intents") or [] if isinstance(r, Mapping) and r.get("event")]
    synced = {
        row.get("file") for row in doc.get("synced_intent_files") or []
        if isinstance(row, Mapping)
    }
    for file in sorted((INTENT_DIR if intent_dir is None else intent_dir).glob("*.yaml")):
        if file.is_symlink() or not file.is_file():
            continue
        record = yaml.safe_load(file.read_text())
        if isinstance(record, Mapping) and record.get("event"):
            rows.append({**record, "intent_file": file.name, "synced": file.name in synced})
    return rows


def latest_by_event(rows: Iterable[Mapping]) -> dict[str, dict]:
    """Each event's newest intent; dated files are read in timestamp order."""
    out: dict[str, dict] = {}
    for row in rows:
        event = str(row["event"])
        current = out.get(event)
        row_date, current_date = _as_date(row.get("date")), _as_date((current or {}).get("date"))
        if current is None or (row_date or date.min) >= (current_date or date.min):
            out[event] = dict(row)
    return {event: row for event, row in out.items() if not row.get("synced")}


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
    """Records waiting for triage to sync them to Govern."""
    rows = [r for r in rows if not r.get("synced")]
    stale = sorted(
        (str(r["event"]), str(r.get("intent") or ""), str(r.get("date") or ""), r.get("intent_file", ""))
        for r in rows
        if (d := _as_date(r.get("date"))) is not None and (today - d).days > INBOX_STALE_DAYS
    )
    return {"waiting": len(rows), "stale": [
        {"event": event, "intent": intent, "date": day, **({"intent_file": file} if file else {})}
        for event, intent, day, file in stale]}
