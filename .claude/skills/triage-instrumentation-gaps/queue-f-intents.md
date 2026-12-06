# Queue F: recorded intents

The inbox contains dated YAML intent records and older `intents:` rows in `monitored_events.yaml`.
Triage writes their meaning into Amplitude Govern, the system of record, and clears them from
its queue. A quiet event with an unsynced `retire_activity` or `successor` decision is listed
under "Retired on purpose"; after sync, Govern's `not in use` status carries the same fact.

List pending records with `uv run python -c "import intent_ledger as il; print(*(r for r in il.load_rows() if not r.get('synced')), sep='\n')"`.
The report's `intent_inbox.stale` lists records past 30 days. If there are more than ten,
offer the batch path below.

To find the PR behind a dated record, use `git log --diff-filter=A --format='%h %s' -- <record path>`.
For a legacy row, use `git log -S'"<event>", intent: <kind>' --format='%h %s' -- monitored_events.yaml | tail -1`.

| Row | What you do, then clear it |
| --- | --- |
| `added`, `changed` | Nothing goes to Govern from the row itself; a new event's description is `instrument-analytics-event`'s job, and a missing one shows up in Queue E or the coverage tile. Clear in bulk. |
| `retire_activity` | `event-metadata` Mode: EXISTING on the event: status `not in use: <row date> (<reason>, #<PR>)`. |
| `successor` | `event-metadata` Mode: EXISTING on the old event: `not in use` plus `supersession:` naming `successor:`. Its own rules apply (the successor must have provenance and have fired); if it has not fired yet, leave the row for a later run. |
| `moved` | Nothing for Govern: the same event fires from another file the guard checked. Clear. |
| `relocated` | `event-metadata` Mode: EXISTING to update `fires_on` to the row's `route:`. If the label no longer fits, Queue D raises it separately. |
| `not_a_change` | The guard flagged something that was not a change. Check the PR; if the guard was wrong, tell the reviewer it is a guard bug for engineering (`scripts/analytics-governance/`). |

After syncing or confirming that there is nothing to sync, run
`uv run monitored_events_edit.py mark-intent-synced --record <filename>` for a dated file.
Do not edit or delete it. For a legacy row, use
`uv run monitored_events_edit.py clear-intent --event "<event>" --intent <kind> --date <row date>`.

- **Do not mark a `retire_activity` or `successor` record synced until the monitor can see
  the Govern write.** The monitor reads Govern from
  `mart_analytics.amplitude_taxonomy_event_type`, loaded by Airbyte, which has been paused
  since 2026-11-20 (newest load 2026-11-17, DATA-2840). If `max(_airbyte_extracted_at)` on
  that table (or on its replacement) is older than your write, clearing the record leaves the
  monitor with neither signal and the event comes back red. Write Govern now, clear on a later
  run. Delete this rule once the feed is live again.
- **Metric decisions go to Queue C first.** For dated records with `metric:` or `metrics:`,
  check for an outstanding follow-up for that filename before marking it synced. For a legacy
  metric row, wait until Queue C reports `intent_row_resolved`.
- **Never invent a reason.** The Govern status quotes the row's `reason`. If it is too thin to
  write, ask the reviewer, who can ask the PR author.
- **Batch:** list the rows grouped by kind, take one confirmation per kind, then write and
  clear. Name every Govern write in the PR body (`write-back.md`).
