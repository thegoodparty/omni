---
name: triage-instrumentation-gaps
description: Run the weekly instrumentation-governance review over seven queues, flagged causes (analytics_event_health.py), instrumentation gaps (instrumentation_gaps.py), watchlist proposals (analytics_event_health.py), registry-vs-semantic-layer alignment findings (anchor_alignment.py), surface relabels (surface_drift.py), product labels (analytics_event_health.py), and recorded event intents (the intents: inbox in monitored_events.yaml), entered from the Slack governance digest or a pasted event health console handoff, ending in one PR against main. Also diagnoses the digest's red/yellow health items. Use when the user says "triage instrumentation gaps", "/triage-instrumentation-gaps", "review the watchlist proposals", "triage the alignment findings", picks up the digest's triage line, or asks to look into / diagnose a red, yellow, dormant, flatlined, or misaligned event from the digest. Also use to resolve drift between a governed metric and the product with no digest in hand: an event a semantic-layer metric counts was renamed, moved or stopped firing, or the business group changed what a governed metric means.
---

# Triage instrumentation gaps

The weekly governance review: seven queues, one reviewer, one session, one PR. This file
routes. **Read a queue's file only when that queue has rows this run.**

| Queue | What it holds | Source | Handoff section | Read |
| --- | --- | --- | --- | --- |
| 0 | Flagged events, grouped by the cause that fired | report `flagged` | `## flags` | `queue-0-flags.md` |
| A | Product surfaces the sweep thinks lack an event | `instrumentation_gaps.py --list-new` | `## gaps` | `queue-a-gaps.md` |
| B | Watchlist additions (unwatched OKR legs) and removals (retired in code) | report `proposals`, `removal_proposals` | `## proposals` | `queue-b-watchlist.md` |
| C | A behavior and the governed metric it points at disagree | report `anchor_alignment` | `## alignment` | `queue-c-alignment.md` |
| D | An event's label no longer matches where it fires | `surface_drift.json` | `## surface` | `queue-d-e-labels.md` |
| E | An event with no, or conflicting, Govern `product:` tag | report `label_findings` | `## labels` | `queue-d-e-labels.md` |
| F | Event intents waiting to sync into Govern | `intent_inbox` and dated records | none | `queue-f-intents.md` |

Other files, loaded only when needed:

- `drift.md`: resolve a drift between a governed metric and the product end to end. A
  Queue C case 2 accept, a case 3 yes, or a standalone drift (an event a metric's
  `anchored_on` names was renamed, moved or retired, or the business group changed what a
  metric means; go straight there).
- `diagnose.md`: the digest's 🔴/🟡 items, or a Queue 0 `investigate`.
- `write-back.md`: once every queue with rows is ruled. Gotchas-book proposals, then one
  PR through `ship-pr`.

This skill orchestrates existing modules and the `event-metadata`,
`instrument-analytics-event` and `ship-pr` skills. It never re-implements enumeration,
judgment or proposal detection.

## Setup

<!-- BEGIN: resolve-runbooks-dir (keep in sync across commands/*.md) -->

> **Where this runs:** Runbooks lives in the `omni` monorepo at `packages/runbooks`. All paths below (`scripts/python/...`, `books/.env`, `scripts/.env`) are relative to that package root. When invoked from any directory, first resolve and `cd` into it:
>
> 1. If `$RUNBOOKS_DIR` is set, use it.
> 2. Else first that exists: `$HOME/Documents/gp/dev/omni/packages/runbooks`, `$HOME/code/omni/packages/runbooks`, `$HOME/omni/packages/runbooks`.
> 3. Else ask the user where the omni repo is (the runbooks package is at `<omni>/packages/runbooks`); suggest `export RUNBOOKS_DIR=<omni>/packages/runbooks` in their shell profile.

<!-- END: resolve-runbooks-dir -->

Every `uv run` below runs from `<runbooks>/scripts/python`, in the omni checkout the PR is
opened from. Needs `uv`, `gh`, a clean working tree, `CLICKUP_API_KEY` in `scripts/.env`
(never read that file; `clickup_api.py` loads it) and `SLACK_EVENT_LIFECYCLE_CHANNEL_ID`.

## Load the run

**A pasted console handoff** (starts `DATA-2546 triage handoff`): take `run_date` from its
`run:` line and skip Slack. The reviewer already looked at the evidence and chose a verb per
row, so do not re-ask; what is still yours is everything after the verb. Shape:

```
DATA-2546 triage handoff
run: 2026-09-28
judgments: 12

## flags
- govern: call_site_removed@2026-09-01
  reason: <why>
  proof: <the commit or PR that deleted the call site>
- investigate: orphaned_firing  [overridden]
  reason: <why>
  - ticket (34 events): <why these ones>
      <event name>
```

- `[overridden]`: the reviewer did not take the suggestion. Informational only.
- An indented `- <verb> (N events):` block is a ruling on **part** of the item above it.
  Apply the item-level verb first, then the part.
- **Judgments are stamped with a run.** If a newer run has landed, membership may have
  moved: re-check before applying and report what changed.

**A bare `YYYY-MM-DD`**: that is `run_date`.

**A Slack permalink** (`…/archives/<channel>/p<digits>`): `p1234567890123456` is message
ts `1234567890.123456`; `slack_read_thread` it.

**Nothing**: `slack_read_channel` on `SLACK_EVENT_LIFECYCLE_CHANNEL_ID` (limit 20), take the
newest message starting `📊 Analytics event health & instrumentation gaps — <run_date>`
(fall back to `slack_search_public` for that phrase), and `slack_read_thread` it. The thread
carries every queue's section and the `🛠 Triage:` line.

Slack is read-only here: never `slack_send_message`. An ad hoc post duplicates the digest
and trains the channel to ignore it.

## The health report

Queues 0, B, C and E and Diagnose read the monitor's JSON report, which is gitignored and
exists only as a CI artifact or a local run. Resolve it once, in this order, and check
that its `run_date` field matches before using it:

1. `instrumentation_data/analytics_event_health_report.json`, if its `run_date` matches
   (a stale local copy is common; delete it if it does not).
2. The CI artifact: find the `analytics-governance` run for that date
   (`gh run list --workflow analytics-governance.yml --limit 20 --json databaseId,createdAt`,
   match the first 10 characters of `createdAt`), then
   `gh run download <id> --name analytics-event-health-report --dir instrumentation_data`.
3. Recompute (Databricks OAuth): `uv run analytics_event_health.py --today "$run_date"
   --no-log --json instrumentation_data/analytics_event_health_report.json`. `--no-log`
   keeps it from rewriting the git-tracked log and state the scheduled run owns.

If all three fail, stop, name the run date, and point at `docs/databricks.md` for
credentials. Never rule on a guessed report.

## Rules for every queue

- **Read `books/analytics-governance-gotchas.md` before ruling on anything.** It is the
  symptom table of traps that produced confident, wrong verdicts here.
- **Every write to `monitored_events.yaml` goes through `monitored_events_edit.py`**
  (`add-event`, `dismiss`, `keep`, `remove-event`, `clear-intent`, `mark-intent-synced`). It checks membership
  and edits as text. A hand edit is only for what it does not cover
  (a behavior surface, a caveat), and then as text, never through a YAML dumper.
- **Never edit product code.** An accepted gap becomes a ticket or goes to
  `instrument-analytics-event`.
- **A Govern write is not a repo change.** It appears in no diff, so the PR body names
  every one (see `write-back.md`).
- **A per-event `reviewed` or `ticket` inside a cause has no store.** Record it
  in the PR body and tell the reviewer the digest will raise it again.
- **Never decide a question that is the reviewer's** (a Queue C case 3, a drift A). Ask
  and stop.
