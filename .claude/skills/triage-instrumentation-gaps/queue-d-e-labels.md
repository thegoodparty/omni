# Queues D and E: surface relabels and product labels

## Queue D: surface relabels

**Get the batch:** the console's surface queue, or `instrumentation_data/surface_drift.json`
rows with disposition `new`/`open`. Rows already `accepted` (a console accept from an
earlier session, or a `relabels:` row a PR merged) need no ruling: go straight to
"Apply accepted relabels".

| Verb      | What you do |
| --------- | ----------- |
| `accept`  | `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/surface-drift.ts" dispose "<event>" --as accepted`, then apply it below. When the console handoff carries an `area:` line (the event fires from several areas and the reviewer picked one), add `--area "<area>"`. Without it the dispose refuses a multi-area row. |
| `dismiss` | `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/surface-drift.ts" dispose "<event>" --as dismissed --reason "<why>"`. It stays quiet until the event's areas change. |
| `defer`   | `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/surface-drift.ts" dispose "<event>" --as open`. |

**Apply accepted relabels.** For each `accepted` row, hand the row to `event-metadata`
in Mode: RELABEL. On a confirmed write, `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/surface-drift.ts" dispose "<event>" --as applied`.
A row that event-metadata refused (an OKR event, or one needing a status change) stays
`accepted`; say why in the PR body.

`surface_drift.json` is state, so these dispositions ride the one triage PR like the gap
dispositions do. Never hand-edit the JSON.

## Queue E: product labels

**Get the batch:** `label_findings` in the monitor result (the digest thread's "Product
labels" section), or the console's labels queue. Each row is an event with kind
`no_product_label` or `product_label_conflict`.

A console handoff's `## labels` section names each event by its exact `event_type` and
uses the verbs below as written. The console offers `label` only on a missing tag and
`fix` only on a conflict. If a verb does not match the row's kind, re-check the kind in
this run's `label_findings` before writing anything.

| Verb      | What you do |
| --------- | ----------- |
| `label`   | Hand the event to `event-metadata` to write the Govern `product:` tag in Amplitude. |
| `fix`     | For a conflict, correct the tag (or the name, if the tag is right) via `event-metadata`. |
| `dismiss` | `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/monitored-events-edit.ts" dismiss --event "<event_type>" --reason "<why>" --date <run_date>`; the finding stops. |

Labels written in Amplitude need no repo change. A `dismissed:` row rides the one triage PR.
