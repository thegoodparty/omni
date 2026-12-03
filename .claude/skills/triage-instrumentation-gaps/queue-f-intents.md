# Queue F: recorded intents

The `intents:` block of `monitored_events.yaml` is an inbox. Every PR that changes an
analytics event adds a row there (the Analytics Guard requires it), saying what the change
is and why, in the requester's words. Triage moves each row's meaning into Amplitude Govern,
which is the system of record, then deletes the row. Until then the monitor reads the row
directly: a quiet event with a `retire_activity` or `successor` row is listed under
"Retired on purpose" instead of being flagged. After the sync, Govern's `not in use`
status carries the same fact.

Rows: read the block itself (`uv run python -c "import intent_ledger as il; print(*il.load_rows(), sep='\n')"`).
The report's `intent_inbox.stale` lists rows past 30 days; the digest shows them as
"Intent rows not synced". Empty block: say so and move on. Past about 10 rows, offer the
batch path below.

To find the PR behind a row (Govern's status line cites it):
`git log -S'"<event>", intent: <kind>' --format='%h %s' -- monitored_events.yaml | tail -1`.

| Row | What you do, then clear it |
| --- | --- |
| `added`, `changed` | Nothing goes to Govern from the row itself; a new event's description is `instrument-analytics-event`'s job, and a missing one shows up in Queue E or the coverage tile. Clear in bulk. |
| `retire_activity` | `event-metadata` Mode: EXISTING on the event: status `not in use: <row date> (<reason>, #<PR>)`. |
| `successor` | `event-metadata` Mode: EXISTING on the old event: `not in use` plus `supersession:` naming `successor:`. Its own rules apply (the successor must have provenance and have fired); if it has not fired yet, leave the row for a later run. |
| `moved` | Nothing for Govern: the same event fires from another file the guard checked. Clear. |
| `relocated` | `event-metadata` Mode: EXISTING to update `fires_on` to the row's `route:`. If the label no longer fits, Queue D raises it separately. |
| `not_a_change` | The guard flagged something that was not a change. Check the PR; if the guard was wrong, tell the reviewer it is a guard bug for engineering (`scripts/analytics-governance/`). |

Clear each row with
`uv run monitored_events_edit.py clear-intent --event "<event>" --intent <kind> --date <row date>`.

- **A row with `metric:` is Queue C's first.** Do the `anchored_on` work there; clear the row
  only once Queue C reports `intent_row_resolved` for it.
- **Never invent a reason.** The Govern status quotes the row's `reason`. If it is too thin to
  write, ask the reviewer, who can ask the PR author.
- **Batch:** list the rows grouped by kind, take one confirmation per kind, then write and
  clear. Name every Govern write in the PR body (`write-back.md`).
