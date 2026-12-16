# Analytics event intent

Add one dated YAML file for each intentional event modification in the PR that makes it. Ask the human who requested the change what it does and why. Record their answer, not a guess.

Name the file `YYYY-MM-DD-HHMMSS-event-slug.yaml`, using UTC and a short event slug. Use a distinct timestamp or slug for each file. The `date` must match the filename. For example, `2026-12-02-213045-outreach-draft-saved.yaml` could contain:

```yaml
event: Outreach - Draft Saved
intent: changed
reason: Record which outreach channel the draft belongs to.
date: '2026-12-02'
```

Use `added` for a new event, `changed` for ordinary changes such as adding a property, `retire_activity` for a removal, or `successor` with `successor:` for a rename or replacement. Also record the new event if the detector sees it as an addition. Use `moved` with `to:` for a moved call, or `relocated` with `route:` for a moved page. Use `not_a_change` only to explain a false positive. Name an affected key metric in `metric:`, or use `metrics:` for several, when the guard requires a per-metric explanation.

Do not edit, delete, or rename old records to justify a new change. Add another file. The legacy `intents:` in `packages/runbooks/scripts/python/monitored_events.yaml` are historical; do not append new rows there. Product-area metadata corrections continue to use `relabels:`.

Every detected event change needs an intent record. Only changes to events tied to active key metrics need the separate **Analytics Approval** review, unless a designated reviewer opened the PR.

The scheduled OKR follow-up stops once the old leg is no longer watched or its path has been updated. If Product Analytics decides to keep the old leg, dismiss just that follow-up:

```sh
uv run monitored_events_edit.py dismiss --event '<event>' --metric '<metric>' \
  --intent-file '<filename>' --reason '<why>' --date '<YYYY-MM-DD>'
```

Run this from `packages/runbooks/scripts/python`. The file stays in place, and its dismissal does not hide a later intent for the same event.
