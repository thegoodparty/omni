# Queue B: watchlist proposals

From the health report (see SKILL.md):

- `proposals`: OKR legs in a watched family not yet watched, each
  `{event_type, family, first_seen_date}`.
- `removal_proposals`: watched `events:` rows retired in code, each
  `{event_type, reason: retired, retired_date}`. A handoff names them `remove:<event_type>`.
- `unneeded_proposal_count` is information, not a queue.

Empty: say so and move on. Past about 5 rows, offer batch over one-by-one.

| Verb | What you do |
| --- | --- |
| `accept` | Confirm it is genuinely instrumented (`rg -F "<event_type>" packages/`), then `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" add-event --event "<event_type>" --family <family>`. It skips an existing row and an event already a behavior's `instrumented_by` (validation rule 8 rejects that duplicate anchor). |
| `dismiss` | Ask for a reason, then `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" dismiss --event "<event_type>" --reason "<why>" --date <run_date>` |
| `defer` | Nothing. It comes back next run within its 90-day window. |
| `remove` | `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" remove-event --event "<event_type>"`. Removal is always this human step; the monitor never edits the file. It refuses an OKR leg (the monitor never proposes one). |
| `keep` | The retirement is wrong or the row is still wanted. Ask for a reason, then `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" keep --event "<event_type>" --reason "<why>" --date <run_date>`. Never proposed for removal again. |
| `defer` (removal) | Nothing. Proposed again next run, but Slack only counts it. |
