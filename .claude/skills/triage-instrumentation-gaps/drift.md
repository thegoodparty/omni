# Resolve a drift end to end

The procedure behind every case 2 accept, every case 3 yes, and every standalone drift.
Steps 1 to 6 are read-only and come before any plan is shown to the reviewer. Bring the
reviewer the findings of steps 3 to 6 and the drift type **before** building anything:
a specified change still leaves decisions that are theirs.

Queries below run from `<runbooks>/scripts/python` as
`PYTHONPATH=. uv run python -c "import databricks_oauth as dbc; print(dbc.run_query('''<sql>''').to_string())"`.
Keep `.to_string()`: pandas otherwise elides columns, and the elided column is usually
the one that matters. The events table is `dbt.stg_airbyte_source__amplitude_api_events`;
`:` property paths are case-insensitive.

1. **Name the drift** (A, B or C, per the SOP), or confirm the type the Queue C case
   already gave it (a case 2 accept is B, and so is a case 3 yes whose `business_rule`
   already covers the event). For A or C, continue only once the business
   group's ruling is in hand: stop and wait if it is not, and carry on if it is. A rename can hold a C inside a
   B; step 5 is where that surfaces, and it stops there.

   **For drift A there is no old-to-new name map**, so steps 3 to 6 read differently.
   Step 3 pins the dates of the cliff that prompted the ruling and cross-checks them
   against the product DB, so "the event broke" and "usage stopped" are told apart.
   Step 4 is skipped unless a leg is being retired. Steps 5 and 6 become an inventory:
   every event that fires for each channel the ruling names, its call sites, the
   property that separates the products (`product`), and every reader of the
   metric's flag. A flag can feed a second metric that nobody asked to change (on
   DATA-2609, `is_active_serve_user` also gated the People Served cohort), so name
   each one and let the reviewer decide whether it follows.
2. **Read every gotchas book** in full: `books/analytics-governance-gotchas.md` here,
   and **both** of gp-data-platform's product books,
   `.claude/skills/win-analytics-knowledge/references/gotchas.md` and
   `serve-analytics-knowledge/references/gotchas.md`. The outreach events are shared
   across products, so a trap recorded under one applies to the other: read both,
   whichever product the metric is for. A shared cross-product book is being split
   out of the two (path TBD).
   After drafting the plan, check it against them row by row and say which rows
   applied. On DATA-2584 this check found four defects in a plan drafted without it.
3. **Pin the dates** from the warehouse, and the prod release from `release.yml`, not
   from a ticket:
   ```sql
   select event_type, min(event_time) first_t, max(event_time) last_t, count(*) n
   from dbt.stg_airbyte_source__amplitude_api_events
   where event_type in ('<old>', '<new>') and event_time >= '<cutover minus 14 days>'
   group by 1
   ```
   Read `max(event_time)` over the whole table as the freshness edge; the warehouse lags
   Amplitude, and Amplitude's taxonomy (descriptions, merges) is read live.
4. **Prove removal, three ways, before any `era: historical`:**
   ```bash
   git show <change-sha>^:<registry file> | grep -n '<old>'          # present before
   git grep -n '<old>' origin/main -- packages/gp-webapp packages/gp-api   # absent now
   grep '<old>' instrumentation_data/amplitude_event_provenance.csv    # retired_commit / retired_pr
   ```
   The registry file is `packages/gp-webapp/helpers/analyticsHelper.ts` (client) or
   `packages/gp-api/src/vendors/segment/segment.types.ts` (backend). Also search for a
   composed name (`'<prefix> - ' +`, a template literal). If the three disagree, the
   event is not retired; the leg stays live.
5. **Diff the properties, in code and in data.** Keys first, then the values of every
   property an `excluding` qualifier or a de-duplication key reads:
   ```sql
   select event_type, event_time >= '<cutover>' as post, k as property_key, count(*) n
   from dbt.stg_airbyte_source__amplitude_api_events
   lateral view explode(json_object_keys(event_properties)) as k
   where event_type in ('<old>', '<new>') and event_time >= '<cutover minus 14 days>'
   group by all order by 1, 2, 3
   ```
   ```sql
   select event_type, event_time >= '<cutover>' as post,
     event_properties:<qualifier>::string q, event_properties:<channel property>::string ch,
     count(*) n, count(distinct user_id) users
   from dbt.stg_airbyte_source__amplitude_api_events
   where event_type in ('<old>', '<new>') and event_time >= '<cutover minus 14 days>'
   group by all order by 1, 2, 3, 4
   ```
   Then read every call site of the new event and note the qualifier value each sends,
   including paths with no rows yet. Two questions: does each `excluding` still exclude
   exactly what it did, and does every key a model de-duplicates on still exist? A path
   that now passes a qualifier it used to fail (or the reverse) and is not named by the
   rule is **drift C**: stop and take it to the reviewer. So is a **new key that splits
   the population** (`product: win|serve`, `fanout`) where the old event could not tell
   the groups apart: counting it as before is the status quo, but it is now a choice,
   and the reviewer makes it. Once the business group has ruled, carry on from step 6
   with the ruling as part of the plan. The macros compile only `method` and `product`
   exclusions (`is_outreach_activation_event`, `product_output_predicate`), so a group
   separable only by another property cannot be excluded without a macro change.
6. **Find every reader, more than one way**, in both repos:
   ```bash
   # gp-data-platform
   git grep -n -e '<old>' origin/main
   git grep -n -e metric_anchored_events -e is_outreach_activation_event \
     -e is_product_output_event -e is_dashboard_view_event -e amplitude_event_is_recurrent \
     origin/main -- dbt
   git grep -n "like '<old prefix>" origin/main -- dbt/project/macros   # pattern classifiers
   # omni
   git grep -n -e '<old>' origin/main -- packages/runbooks
   ```
   Macro-derived readers pick up a new leg on their own. Anything that names the event
   literally, keys on one of its properties, or pins the leg list in a test does not.
   **Tests that assert something about the metric are readers too**: an
   `expression_is_true` on `is_activated` encodes the old definition as surely as a
   literal does, and only fails in the CI build. Grep the yaml for the metric's flag
   and its columns (`git grep -n -e 'is_activated' -e 'total_campaigns_sent' -- '*.yml' '*.yaml'`)
   and read each test against the new rule.
   Then **measure the gap**: users whose only qualifying event since the cutover is the
   new name, split into headcount lost (never qualified otherwise) and activity lost.

   **Then put the reviewer's decisions to them as one batch**, before any plan. These
   four come up on every drift, and asked one at a time they cost a round each:
   - **Does the rule have more than one condition** (an AND, such as "sent a poll AND
     pledged")? Say which condition the change touches, and whether the others stay.
   - **Does the metric's flag feed anything else?** Name every other metric or cohort
     that reads it (a column, a gold view, a resolver). Changing it moves them too.
   - **Is any channel the rule names uninstrumented?** For each, say whether it is a
     definitional exclusion (nothing happens in the product) or a gap to ticket.
   - **Is the metric compiled from its declaration, or hard-coded in SQL?** If the leg
     list is only documentation, moving it onto a macro is part of the plan.

   Add anything specific to this drift to the same message, and stop until it is
   answered.
7. **Plan the PRs in the SOP's order** and show the plan. gp-data-platform branches are
   lowercase `data-<number>/<slug>` from `origin/main`, opened through that repo's `pull-request`
   skill, titled `[<TICKET>] …`:
   1. **Preparation PR (no `sem_*.yml`).** Literal readers, de-duplication and property
      fixes, `assert_*` tests. Intermediate yaml docs may ride here; a mart yaml
      (`m_*.yaml`) may not, because CI runs
      `dbt build --full-refresh --select state:modified+` and one mart description
      pulled 1,720 nodes. Merges first: the sem PR changes what these models count.

      Before opening it, from `dbt/project`:
      - **Size the rebuild:** `dbt ls --quiet --output name --resource-type model -s <each changed model>+`.
      - **Compare old and new against prod.** `dbt compile -s <model> --output json`
        on `main` and on the branch, pull `compiled` out of the JSON, and run both.
        Report total rows, users, and the post-cutover slice by channel. Any
        difference must be explained row by row.
      - **Repoint dev schemas first.** Compiled SQL resolves a `ref` to your
        `private_*` schema whenever an object of that name exists there, even a
        stale hand-made one, and says nothing. Grep the compiled SQL for `private_`
        and point each hit at `dbt` before running it.
      - **Know what prod cannot show you.** A model that reads a column the sem
        change itself recomputes upstream (the win_activity rollups read
        `is_recurrent` from the event catalog) runs against a stale prod copy of
        that column. Validate it in the CI build, and say so in the PR.
      - **A model whose SQL comes from the declaration is not "modified".** A model
        that compiles its legs from `anchored_on` through a macro changes what it
        computes when only the sem file changes, but `state:modified+` does not
        select it. Neither the PR's CI nor the merge-time job rebuilds it; prod
        picks up the new legs only on the next scheduled full build, while its
        downstream models rebuild at merge against the stale copy. Select it
        explicitly in the dev build, say so in the sem PR, and in step 8 check its
        `last_altered` before reading the value. DATA-2614 makes the merge job select
        these models; delete this note when it ships.
   2. **Sem PR.** Before editing any `sem_*.yml`, ask the reviewer, as its own question
      and nothing else: "This will change the semantic layer and notify people. Are you
      sure?" Then add the new leg, keep the old one with
      `era: historical   # <last fired>, removed in #<PR>`, update the pin tests in
      `analytics/tests/test_semantic_catalog_anchors.py`, and put
      `<!-- semantic-value: <metric> = <count> -->` in the body for each metric whose
      build moved, computed by query under the new legs. `description` and `known_gaps`
      change only if the rule's wording is now wrong; the rename itself belongs in the
      leg comment. Then, from `analytics/diagnostics`, run
      `uv run python -m semantic_catalog.cli --write` and commit the regenerated
      `canonical_metrics.md` projections, or the blocking catalog-freshness gate
      fails. Open it as a **draft**: a draft posts nothing, and the review groups
      are only notified when it is marked ready. **Never mark it ready yourself.**
      Ask the reviewer, as its own question, whether to mark it ready, and stop until
      they answer. Once it is marked ready, check `requested_reviewers`. While DATA-2593 is open
      the `routing` job cannot request teams (it fails with a 404), so add by hand
      exactly the teams its lane summary names, and no others:
      `gh pr edit <n> --add-reviewer thegoodparty/semantic-layer-data` and/or
      `thegoodparty/semantic-layer-business`.

      **Merged before review? Record the sign-off; never revert.** A revert is a second
      layer change and re-notifies both groups. Open a gp-data-platform PR that
      hand-authors the entries in
      `analytics/diagnostics/semantic_catalog/config/ratifications.yml`: each half's
      `approved:` is the date that group's first human approval lands, `approved_by_pr`
      is the ratification PR you are opening (never the sem PR that merged early), `rule_sha`/`build_sha`/`value_at_signing` come from the merged
      change, and a comment says why it is hand-authored. Request both teams. Merge only
      when each group has a human approval from a current member
      (`gh pr view <n> --json reviews` against
      `gh api orgs/thegoodparty/teams/<team>/members`); delegate-reviewer does not
      count. If an approval lands on a later date than the file says, correct that half
      first. After merge the publish run should print "nothing recorded; no PR to open",
      because the hand-authored entry already holds the sign-off. gp-data-platform #1123 (DATA-2584) is
      the worked example.
   3. **Mart docs PR**, only when an `m_*.yaml` description is now wrong (it names
      the old event, or describes the old rule). Open it after the sem PR merges, so
      the descriptions match what shipped, and keep it to `m_*.yaml` descriptions:
      it is alone because CI full-refreshes everything downstream of a changed mart
      (the 1,720 nodes above). It does not gate the omni PR.
   4. **omni PR**, from a fresh worktree off `origin/main`, after the sem PR merges:
      - **Refresh the OKR copy first:** `npx --no-install tsx "$(git rev-parse --show-toplevel)/scripts/analytics-governance/sem-anchors.ts" refresh-vendored`
        writes the merged sem files into `instrumentation_data/sem/` (the scheduled run
        does the same twice a week). Then
        `test_committed_registry_has_no_case_1_drift_against_the_okr_copy` lists every
        case 1 finding the next scheduled run would raise, offline. Edit until it passes.
        The parser fixture under `scripts/python/fixtures/` needs refreshing only when a
        test reads a leg from it.
      - **Case 1 edits** in `monitored_events.yaml`, per the case 1 kinds in `queue-c-alignment.md`. A rename can
        move the call site as well as the name, so read each new event's call sites at
        HEAD and repoint `path`, not just `instrumented_by`.
      - **Then grep the whole yaml for every old name.** Queue C only compares
        behaviors that carry a `metric:` pointer, so a behavior without one keeps
        pointing at the old event and the old file, and nothing reports it. Repoint
        those too; they are the same edit.
      - **Rewrite any caveat or surface the ruling overturned.** A surface with
        `instrumented_by: null` and a comment saying a channel is excluded by
        definition is exactly what a definition change makes false.
      - **Tests naming the old leg stay** while the leg is declared `era: historical`;
        they are still true. Add one for any new qualifier the parser has to keep.
   5. **Watching CI.** Read the dbt Cloud run itself
      (`/api/v2/accounts/<acct>/runs/<run>/?include_related=["run_steps"]`, token in
      `~/.dbt/dbt_cloud.yml`, never printed): the GitHub badge lags the run by minutes
      and names no failing node. Write the watch so a GitHub API error retries rather
      than ending the loop, or a blip reads as silence. **Read delegate's latest verdict
      on every poll, never the first one you see.** Delegate can post a second review on
      the same commit that contradicts the first ("approve", then "request changes"), and
      as a COMMENTED review it does not clear GitHub's approved state, so a watch that
      latches on the first verdict merges over open findings. Re-read it immediately
      before merging.
8. **After merge, verify:** the ratification follow-up PR opened, the catalog
   regenerated, the prod value matches the `semantic-value` line, the digest's
   `okr_anchor_dormant` latch for the old leg cleared, and anything predicted during
   planning (no step at the cutover, no double count) re-measured. Read the latch from
   `latches` in the committed `analytics_event_health_state.json` before and after the
   first scheduled run past the merge, not from the digest text alone. Compare each
   table's `last_altered` against the merge time first: a mart can rebuild before an
   upstream it reads, and then it still shows the old value. Confirm the mart docs PR
   (step 7.3) merged, or say why no `m_*.yaml` description needed it. Then update the
   docs that describe the metric, and move the ticket to done with a resolution comment.
