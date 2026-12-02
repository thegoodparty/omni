# Queue A: instrumentation gaps

```bash
npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/instrumentation-gaps.ts" --today "$run_date" --list-new
```

Read-only. Prints this run's untriaged gaps as JSON: `id`, `surface_type`, `location`,
`rubric_rule`, `dashboard_question`, `judge_reason`, `rank`, and on newer entries `value`,
`answers_question`, `fix`, `extend_event`, `extend_property`, `prior_ruling`.

- **`value: low`**: no question anyone asked needs it. **Leave it unruled** unless the
  reviewer has a reason: `defer` writes `open`, which the sweep never re-judges, so it
  could never turn `needed` later.
- **`fix: extend`**: covered by adding `extend_property` to `extend_event`. On accept, the
  ticket names that event and property, not a new event.
- **`prior_ruling`**: a resplit predecessor's decision. Show it beside the judge's verdict;
  it is usually the same call.

Empty batch: say so and move on.

## Rule them

There is exactly one write path into `instrumentation_gaps.json`: a review artifact loaded
back with `--load-review`.

```bash
npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/instrumentation-gaps.ts" --today "$run_date" --review-artifact /tmp/gap-review-$run_date.md
# fill each block's `- disposition:` and `- reason:`
npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/instrumentation-gaps.ts" --today "$run_date" --load-review /tmp/gap-review-$run_date.md
```

Fill the artifact one of three ways:

- **Interactive** (5 or fewer): show each gap and ask accept, dismiss or defer.
- **Batch** (more than 5): give the reviewer the path to fill in their editor.
- **Handoff**: copy each `## gaps` verb onto the block with the same id
  (`location#surface_type`). A gap the handoff does not mention stays blank, which means
  still new.

| Verb | Stored as | Then |
| --- | --- | --- |
| `accept` | `accepted` | Act on it, below. |
| `dismiss` | `dismissed` | Always capture a reason: it is what stops the re-nag. |
| `defer` | `open` | Collapses to a count line; re-reviewable later. |

`- disposition:` takes the verb or the stored value. Anything else is skipped with a stderr
warning, so check the applied count `--load-review` prints against the blocks you filled.

## Act on accepted gaps

Skip a gap that is already actioned:

```bash
npx --no-install tsx --eval '
const { loadState, isActioned } = require(process.argv[1])
const entry = loadState("instrumentation_data/instrumentation_gaps.json")[process.argv[2]]
console.log(isActioned(entry), entry.ticket_url, entry.actioned_at)
' "$(git rev-parse --show-toplevel)/scripts/analytics-governance/instrumentation-gaps.ts" '<gap_id>'
```

Otherwise offer, per gap:

**File a ticket (default)** in the Data backlog, list `901326391561`. Build the payload with
`json.dumps`, never by templating text into a JSON literal; every ticket this skill files
follows this rule.

```bash
python3 -c '
import json
print(json.dumps({"name": "<dashboard_question, or the gap id>", "markdown_description":
  "**Surface type:** <surface_type>\n**Location:** `<location>`\n"
  "**Rubric rule:** <rubric_rule>\n**Dashboard question:** <dashboard_question>\n"}))
' > /tmp/gap-ticket-payload.json
uv run clickup_api.py POST list/901326391561/task @/tmp/gap-ticket-payload.json
```

**Do it now**: hand `location`, `surface_type` and `dashboard_question` to
`instrument-analytics-event` in this session.

Then stamp the gap so a re-run never double-files it (drop `ticket_url` for do-it-now).
`stampGap` sets only the fields passed, so stamping twice is safe.

```bash
npx --no-install tsx --eval '
const { writeFileSync } = require("node:fs")
const { loadState, stampGap } = require(process.argv[1])
const path = "instrumentation_data/instrumentation_gaps.json"
const state = loadState(path)
stampGap(state, process.argv[2], { ticketUrl: process.argv[3] || null, actionedAt: process.argv[4] })
writeFileSync(path, JSON.stringify(state, null, 2) + "\n")
' "$(git rev-parse --show-toplevel)/scripts/analytics-governance/instrumentation-gaps.ts" '<gap_id>' 'https://app.clickup.com/t/<id>' "$run_date"
```
