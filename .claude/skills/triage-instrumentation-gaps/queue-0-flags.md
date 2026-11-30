# Queue 0: flagged causes

The digest's **Flagged (by cause)** section, the console's flags queue, or the report's
`flagged` set. `cluster_flagged` groups flags by the reason they fired, so one deploy that
stranded twenty-two name constants is one ruling.

The unit is the **cause key**, exactly as the digest prints it, qualifier included
(`call_site_removed@2026-09-01`), or bare (`orphaned_firing`, `never_observed`,
`intent_divergence`, `dormant_elevated`, `anomaly_drop`, `counter_blind_spot`,
`okr_anchor_dormant`). A mangled qualifier silently matches nothing.

| Verb | What you do |
| --- | --- |
| `govern` | Hand each member event to **`event-metadata`** to write its Govern status, carrying the handoff's `proof:` as the code-removal evidence. A `proof:` starting `no removal:` means this is **not** a retirement: do not write a retirement status. No repo change. |
| `dismiss` | `uv run monitored_events_edit.py dismiss --cause "<cause key>" --reason "<why>" --date <run_date>` |
| `ticket` | File a ClickUp ticket in the Data backlog (payload rule in `queue-a-gaps.md`). It does **not** stop the nagging: ask whether the reviewer also wants it dismissed with the ticket URL as the reason. Do not decide for them. |
| `investigate` | Run `diagnose.md` on the cause's member events. Nothing is written. |
| `unwatch` | Only on `dormant` / `dormant_elevated`. `uv run monitored_events_edit.py remove-event --event "<event>"` per member. It touches only `events:` rows, never a behavior surface, and refuses an OKR leg (its watch follows the semantic layer). A member with no row is skipped. |

`okr_anchor_dormant` and `counter_blind_spot` cannot be dismissed (the edit script and the
monitor both refuse). A latched anchor clears on recovery or an upstream `anchored_on`
change; a blind spot is fixed in `count_call_sites`. The console offers no dismiss on them,
so a handoff carrying one is a bug: say so.

A dismissed cause stays in the digest struck through with its live count, so a cluster
that keeps growing after it was settled is still visible.

**A ruling on part of a cause**: per-event `govern` goes to `event-metadata` the same way.
Per-event `reviewed`, `dismiss` and `ticket` have no store: never turn them into a `cause:`
row (silences every event under the cause) or an `event:` row (a watchlist rejection that
silences no flag). Record them in the PR body and file any ticket asked for.
