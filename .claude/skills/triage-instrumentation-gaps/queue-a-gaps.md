# Queue A: instrumentation gaps

```bash
uv run instrumentation_gaps.py --today "$run_date" --list-new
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
uv run instrumentation_gaps.py --today "$run_date" --review-artifact /tmp/gap-review-$run_date.md
# fill each block's `- disposition:` and `- reason:`
uv run instrumentation_gaps.py --today "$run_date" --load-review /tmp/gap-review-$run_date.md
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
uv run python -c "
from pathlib import Path
from instrumentation_gaps import load_state, is_actioned
e = load_state(Path('instrumentation_data/instrumentation_gaps.json'))['<gap_id>']
print(is_actioned(e), e.get('ticket_url'), e.get('actioned_at'))"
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
`stamp_gap` sets only the fields passed, so stamping twice is safe.

```bash
uv run python -c "
import json
from pathlib import Path
from instrumentation_gaps import load_state, stamp_gap
p = Path('instrumentation_data/instrumentation_gaps.json')
state = load_state(p)
stamp_gap(state, '<gap_id>', ticket_url='https://app.clickup.com/t/<id>', actioned_at='$run_date')
p.write_text(json.dumps(state, indent=2, sort_keys=True) + '\n')"
```
