"""The triage write path into monitored_events.yaml (DATA-2716).

The file is hand-maintained and comment-heavy, so every edit is a line insert or delete on
the text, never a YAML round-trip (a dumper strips the comments and section banners). Each
command checks membership first, so re-applying a ruling is a no-op rather than a
duplicate row, and re-parses the result: the target section must change by exactly one row
and every other section must be unchanged. `remove-event` refuses an event a governed
metric declares (an OKR leg): that watch belongs to the semantic layer.

    uv run monitored_events_edit.py add-event --event "<event>" --family <family>
    uv run monitored_events_edit.py dismiss --event "<event>" --reason "<why>" --date <run_date> [--metric <m>]
    uv run monitored_events_edit.py dismiss --cause "<cause key>" --reason "<why>" --date <run_date>
    uv run monitored_events_edit.py keep --event "<event>" --reason "<why>" --date <run_date>
    uv run monitored_events_edit.py remove-event --event "<event>"

Exit 0 on a write or an already-present skip, 2 on a refusal.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Mapping
from pathlib import Path

import yaml

import analytics_event_health as aeh
import behavior_registry as br
import sem_anchors

_TOP_LEVEL_KEY = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*):")


class Refused(Exception):
    pass


def _quote(value: str) -> str:
    # JSON strings are valid YAML double-quoted scalars, escapes included.
    return json.dumps(value, ensure_ascii=False)


def _key_of(line: str) -> str | None:
    match = _TOP_LEVEL_KEY.match(line)
    return match.group(1) if match else None


def _section_span(lines: list[str], key: str) -> tuple[int, int] | None:
    start = next((i for i, line in enumerate(lines) if _key_of(line) == key), None)
    if start is None:
        return None
    end = next((i for i in range(start + 1, len(lines)) if _TOP_LEVEL_KEY.match(lines[i])),
               len(lines))
    return start, end


def _insert_row(text: str, key: str, row: str) -> str:
    lines = text.splitlines()
    span = _section_span(lines, key)
    if span is None:
        body = text if text.endswith("\n") else text + "\n"
        return f"{body}{key}:\n{row}\n"
    start, end = span
    lines[start] = f"{key}:"  # a placeholder `key: []` takes no block rows
    rows = [i for i in range(start + 1, end) if lines[i].startswith("  - ")]
    at = (rows[-1] if rows else start) + 1
    lines.insert(at, row)
    return "\n".join(lines) + "\n"


def _load(text: str) -> dict:
    try:
        return yaml.safe_load(text) or {}
    except yaml.YAMLError as exc:
        raise Refused(f"the result would not parse ({exc.__class__.__name__}); nothing written")


def _okr_events() -> set[str]:
    declared, _ = sem_anchors.load_vendored_anchors()
    return {leg.event for legs in declared.values() for leg in legs}


def _rows(doc: Mapping, key: str) -> list[dict]:
    return [r for r in (doc.get(key) or []) if isinstance(r, Mapping)]


def _write_checked(path: Path, before: dict, after_text: str, key: str, delta: int) -> None:
    after = _load(after_text)
    if len(_rows(after, key)) != len(_rows(before, key)) + delta:
        raise Refused(f"the edit did not change `{key}:` by exactly {delta} row; nothing written")
    untouched = {k for k in set(before) | set(after) if k != key}
    if any(before.get(k) != after.get(k) for k in untouched):
        raise Refused(f"the edit changed a section other than `{key}:`; nothing written")
    path.write_text(after_text)


def add_event(path: Path, event: str, family: str) -> str:
    text = path.read_text()
    doc = _load(text)
    if any(r.get("event") == event for r in _rows(doc, "events")):
        return f"skipped: {event!r} is already an events: row"
    for behavior in _rows(doc, "behaviors"):
        for surface in behavior.get("surfaces") or []:
            if isinstance(surface, Mapping) and br.surface_key(dict(surface)) == event:
                return (f"skipped: {event!r} is already monitored as behavior "
                        f"{behavior.get('id')!r}'s instrument")
    product = "win" if family.startswith("win") else "serve"
    row = (f"  - {{event: {_quote(event)}, product: {product}, family: {family}, "
           "floor: null, owner: TBD}")
    _write_checked(path, doc, _insert_row(text, "events", row), "events", 1)
    return f"added {event!r} to events:"


def dismiss(path: Path, *, reason: str, date: str, event: str = "", cause: str = "",
            metric: str = "") -> str:
    if bool(event) == bool(cause):
        raise Refused("pass exactly one of --event or --cause")
    if cause and cause.partition("@")[0] in aeh.UNDISMISSABLE_CAUSES:
        raise Refused(f"`{cause}` cannot be dismissed; the monitor ignores such a row")
    if cause and metric:
        raise Refused("a cause dismissal carries no metric")
    text = path.read_text()
    doc = _load(text)
    for r in _rows(doc, "dismissed"):
        if cause and r.get("cause") == cause:
            return f"skipped: cause {cause!r} is already dismissed"
        if event and r.get("event") == event and (r.get("metric") or "") == metric:
            scope = f" for {metric}" if metric else ""
            return f"skipped: {event!r} is already dismissed{scope}"
    fields = [f"metric: {_quote(metric)}"] if metric else []
    fields.append(f"cause: {_quote(cause)}" if cause else f"event: {_quote(event)}")
    fields += [f"reason: {_quote(reason)}", f"date: {_quote(date)}"]
    row = "  - {" + ", ".join(fields) + "}"
    _write_checked(path, doc, _insert_row(text, "dismissed", row), "dismissed", 1)
    return f"dismissed {cause or event!r}"


def keep(path: Path, *, event: str, reason: str, date: str) -> str:
    text = path.read_text()
    doc = _load(text)
    if any(r.get("event") == event for r in _rows(doc, "kept")):
        return f"skipped: {event!r} is already kept"
    row = "  - {" + f"event: {_quote(event)}, reason: {_quote(reason)}, date: {_quote(date)}" + "}"
    _write_checked(path, doc, _insert_row(text, "kept", row), "kept", 1)
    return f"kept {event!r}"


def _row_event(line: str) -> str | None:
    try:
        row = yaml.safe_load(line.strip()[2:])
    except yaml.YAMLError:
        return None  # a row continued on the next line; counted as no match, so refused
    return row.get("event") if isinstance(row, Mapping) else None


def remove_event(path: Path, event: str, okr_events: set[str] | None = None) -> str:
    text = path.read_text()
    doc = _load(text)
    if not any(r.get("event") == event for r in _rows(doc, "events")):
        return f"skipped: {event!r} is not an events: row"
    if event in (_okr_events() if okr_events is None else okr_events):
        raise Refused(f"{event!r} is an OKR leg; its watch follows the semantic layer")
    lines = text.splitlines()
    span = _section_span(lines, "events")
    assert span is not None  # the row was found under events: above
    start, end = span
    hits = [i for i in range(start + 1, end)
            if lines[i].startswith("  - ") and _row_event(lines[i]) == event]
    if len(hits) != 1:
        raise Refused(f"expected one single-line row for {event!r}, found {len(hits)}; edit by hand")
    del lines[hits[0]]
    _write_checked(path, doc, "\n".join(lines) + "\n", "events", -1)
    return f"removed {event!r} from events:"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--file", type=Path, default=aeh.WATCHLIST)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("add-event")
    p.add_argument("--event", required=True)
    p.add_argument("--family", required=True)
    p = sub.add_parser("dismiss")
    p.add_argument("--event", default="")
    p.add_argument("--cause", default="")
    p.add_argument("--metric", default="")
    p.add_argument("--reason", required=True)
    p.add_argument("--date", required=True)
    p = sub.add_parser("keep")
    p.add_argument("--event", required=True)
    p.add_argument("--reason", required=True)
    p.add_argument("--date", required=True)
    p = sub.add_parser("remove-event")
    p.add_argument("--event", required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "add-event":
            message = add_event(args.file, args.event, args.family)
        elif args.command == "dismiss":
            message = dismiss(args.file, event=args.event, cause=args.cause,
                              metric=args.metric, reason=args.reason, date=args.date)
        elif args.command == "keep":
            message = keep(args.file, event=args.event, reason=args.reason, date=args.date)
        else:
            message = remove_event(args.file, args.event)
    except Refused as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 2
    print(message)
    return 0


if __name__ == "__main__":
    sys.exit(main())
