# Queue C: registry vs semantic layer

**The rule.** The semantic layer defines every metric: which events count is whatever
gp-data-platform's `sem_*.yml` says under `config.meta.anchored_on`. omni never writes a
metric definition. omni's `behaviors:` are the code map. When the two disagree, fix the side
that is behind, and only that side:

| Case | Who is behind | What you do |
| --- | --- | --- |
| 1 | omni | Edit `monitored_events.yaml`. Mechanical. |
| 2 | the semantic layer | Draft the `anchored_on` change; on accept, a gp-data-platform PR. Never an omni edit that hides it. |
| 3 | unknown, they disagree on scope | Ask the reviewer which side is wrong, then follow that case. |

These map onto the semantic-layer SOP's drift types (gp-data-platform
`analytics/diagnostics/semantic_catalog/templates/sop.md`): case 2 is drift B, case 3 is
drift C, case 1 is the last step of either. Drift A starts from a ruling, not a finding;
see `drift.md`. The SOP owns who decides; this file owns the procedure.

**Get the findings** from the health report's `anchor_alignment` key, sorted case 1, 2, 3.
Each has `case`, `kind`, `behavior_id`, `metric`, `surface_label`, `event_key`,
`suggested`, `evidence`, `headline`. Apply a behavior's findings as a set: a repoint that
names a previously unmonitored leg also discharges that leg's `declared_leg_unmonitored`,
so never add a second surface with the same `instrumented_by` and `page_path`.
Show `headline`, `event_key` and `suggested`; `evidence` exists only on case 2, so for 1 and
3 show the event's `records` row (`status`, `last_seen_date`, `event_count_30d`,
`call_site_count`). Read the declaration itself before proposing anything:

```bash
gh api -H 'Accept: application/vnd.github.raw+json' \
  repos/thegoodparty/gp-data-platform/contents/dbt/project/models/marts/analytics/sem_analytics__users_win.yml \
  | grep -n -A12 "name: <metric>"
```

(`sem_analytics__users_serve.yml` for serve; a local gp-data-platform checkout if `gh`
cannot read it.)

**Handoff verbs** (`## alignment`):

| Verb | Means |
| --- | --- |
| `fix_omni` | Case 1: apply the edit below. On a case 3 row, the reviewer judged omni's behavior wrong: ask what the surface should point at, then edit it as case 1. |
| `draft_upstream` | A case 2 accept, or a case 3 yes. |
| `dismiss` | A case 2 dismiss, or a case 3 no. |
| `defer` | Leave it; it comes back next run. |

**Finding a call site.** Event names live behind `EVENTS.*` constants in
`packages/gp-webapp/helpers/analyticsHelper.ts` (client) or
`packages/gp-api/src/vendors/segment/segment.types.ts` (backend): resolve the constant, then
grep for it. `call_site_count` is blind for many events, so read the site.

## Case 1: edit omni

Edit as text. Case 1 has no dismiss: a stale pointer is always wrong.

- `surface_on_historical_leg`: replace the surface's `instrumented_by` with one of the
  `suggested` legs (a list joined by `, `; event names carry their own spaces and hyphens,
  so split on comma-space). Pick the leg that fires from the surface's `path` file. A key
  like `Viewed[path=/dashboard]` becomes `instrumented_by: Viewed` plus
  `page_path: /dashboard`; a path-qualified page event fires from the route tracker, so
  confirm the tracker covers the path and keep the surface `path` on the page component.
  Rewrite any caveat that names the old leg.
- `declared_leg_unmonitored`: add a surface to the behavior that points at the metric, or,
  if no behavior owns the question, `monitored_events_edit.py add-event` with the `family`
  from the event's row in the report's `records`. Same `page_path` rule.
- `metric_undeclared`: fix a misspelled pointer against the sem file's `name:` values, or,
  if the metric is not governed, remove the pointer and tell the reviewer it is not an OKR
  until declared. No ticket; that is the semantic-layer owners' call.

An `event_key` may carry `[excluding method=manual]`. That is the metric's scope rule over
one event, not a second call site: never mirror it onto a surface. If the exclusion looks
wrong, that is case 2.

A caveat saying re-anchoring is "deliberately not done" or waits for DATA-2421 is history:
rewrite it as part of the edit.

## Case 2: `declared_leg_dead_with_live_successor`

Draft before asking:

```yaml
# in <metric>'s config.meta.anchored_on
- event: <event_key's event>
  era: historical   # <evidence.retired_date, else evidence.last_seen_date, else evidence.latched_since>
- event: <suggested's event>
  path: <suggested's path, when the key carries one>
```

Show the draft, the `evidence`, and the successor's call site at HEAD.

- **accept** → `drift.md`. The draft is only the sem half; a successor usually needs a
  preparation PR first.
- **dismiss** (the successor is not part of the metric) →
  `uv run monitored_events_edit.py dismiss --event "<suggested>" --metric <metric> --reason "<why>" --date <run_date>`.
- **defer** → it re-nags next run.

## Case 3: `live_instrument_not_declared`

Ask, verbatim: "Should `<metric>` count `<event_key>`?" Never decide it yourself.

- **yes** → draft an `anchored_on` addition (the case 2 shape, no `era`). If the metric's
  `business_rule` already covers it, it is drift B: `drift.md`. If counting it changes what
  the rule says, it is drift A: stop until the business group rules, then the
  `business_rule` change rides in the same sem PR. Never add a leg the rule contradicts.
- **no** → `uv run monitored_events_edit.py dismiss --event "<event_key>" --metric <metric> --reason "<why>" --date <run_date>`,
  and add one sentence to the behavior's caveat naming the surface as outside the metric.
- **defer** → leave it. If the reviewer defers to the semantic-layer owners, file a Data
  backlog ticket (list `901326391561`) carrying the drafted addition; otherwise the draft goes in the omni PR
  body under a Queue C heading.

## Analytics intent decisions

Dated files and legacy rows record decisions a PR used to clear the analytics guard.

- `declared_leg_changed_by_pr`: draft the `anchored_on` change the headline names, as any
  case 2. A dated record names its file in the evidence. If the reviewer decides to keep
  the old leg, record a dismissal for that file, event and metric as described in
  `docs/analytics-intents/README.md`.
- `intent_row_resolved`: the upstream change landed for a legacy row. Hand it to Queue F
  (`queue-f-intents.md`), which syncs it to Govern and clears it with `clear-intent`.
- Once a dated record no longer needs a metric follow-up, hand it to Queue F. Sync it
  without editing or deleting the file.
- `not_a_change`: a possible guard false positive. Check the PR; if the guard was wrong,
  file the fix.
- Intents with no `metric:` or `metrics:`, and `moved` intents, go to Queue F.

Queue C writes two repos: the omni edit and the gp-data-platform PR are separate PRs, and
the omni PR body links the other. A finding disappears when the declaration changes, never
because an omni pointer was edited to hide it.
