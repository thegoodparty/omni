# Queue 0: flagged causes

The digest's **Flagged (by cause)** section, the console's flags queue, or the report's
`flagged` set. `cluster_flagged` groups flags by the reason they fired, so one deploy that
stranded twenty-two name constants is one ruling.

The unit is the **cause key**, exactly as the digest prints it, qualifier included
(`call_site_removed@2026-09-01`), or bare (`orphaned_firing`, `never_observed`,
`intent_divergence`, `dormant_elevated`, `anomaly_drop`, `okr_anchor_dormant`). A cause
cannot be dismissed: it clears when it stops applying. A handoff row for a cause with any
verb outside this table (a stale `dismiss` from an older console, for example) is not
applied: say so, write nothing, and never turn it into an `event:` row.

| Verb | What you do |
| --- | --- |
| `govern` | Hand each member event to **`event-metadata`** to write its Govern status, carrying the handoff's `proof:` as the code-removal evidence. A `proof:` starting `no removal:` means this is **not** a retirement: do not write a retirement status. No repo change. |
| `ticket` | File a ClickUp ticket in the Data backlog (payload rule in `queue-a-gaps.md`). It does **not** stop the nagging: the cause comes back next run until it stops applying. Say so. |
| `investigate` | Run `diagnose.md` on the cause's member events. Nothing is written. |
| `unwatch` | Only on `dormant` / `dormant_elevated`. `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" remove-event --event "<event>"` per member. It touches only `events:` rows, never a behavior surface, and refuses an OKR leg (its watch follows the semantic layer). A member with no row is skipped. |

A latched `okr_anchor_dormant` clears on recovery or an upstream `anchored_on` change.
`call_site_removed@unknown` can hold an event still firing because the counter missed its
code: check `last_seen` and search the leaf key before a `govern` retirement.

**A ruling on part of a cause**: per-event `govern` goes to `event-metadata` the same way.
Per-event `reviewed` and `ticket` have no store: never turn them into an `event:` row (a
watchlist rejection that silences no flag). Record them in the PR body and file any ticket asked for.
