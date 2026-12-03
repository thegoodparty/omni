# Analytics event explorer

A browsable surface over the analytics event governance data that otherwise only
exists in the event-state Google Sheet. Answers three questions: do we have an event
for that, is it working, and how are we measuring X.

Tickets: DATA-2506 (the explorer), DATA-2509 (consumer links, intake, usage trial), under
the DATA-2580 epic with the product map and the event health console. The bar at the top
is the same three buttons on all three pages (`surfaces/shared/nav.js`); the console
button shows for the page's owner only. The What's next section also offers the map.
Design doc: `docs/superpowers/specs/2026-09-22-analytics-event-explorer-design.md`
(gitignored, local only).

## The page

`template.html` is one vanilla-JS file. `build.py` inlines the snapshot and the shared
partials into it and writes `analytics-event-explorer.html`, which is published as an
Artifact at `https://claude.ai/artifact/8RStnYhwdSB9r2guuWiw3A`. Open the built file in
a browser to see it locally; tracking and feedback no-op outside claude.ai.

Declaring `db` makes the published artifact organization-internal, so every viewer is
a signed-in GoodParty account — which is what lets a visit be attributed at all.

Its palette, event card, nav bar and usage script are the shared partials in
`../shared/`, inlined by `build.py`, so they are the same on the product map and the
event health console. A change to the card or the theme goes in the partials, not
here. The page's `detail()` calls `EventCard.render` with what only
this page knows (caveats, resolved lineage, browser-or-server, product) through the card's
`opts`; the row badges take their words from `EventCard.verdictFor` too, so a row and its
card cannot disagree.

**OKR tags come from the semantic layer.** `okr_metrics` on each event lists every
governed metric it feeds, read from the `anchored_on` legs in gp-data-platform's
`sem_analytics__users_*.yml`, with the leg's qualifier and whether it is historical;
`okr_labels` carries each metric's label. It is deliberately not the assembler's `okr`
column, which serves the dormancy watch and so keeps one current, unqualified metric per
event.

**`template.html` is also the product map's template.** The map build
(`packages/runbooks/surfaces/product-map/build.py`) renders it with `DATA.page = 'map'`,
which puts the map's tree (`ProductMap`, from `map.js` there) where the events table sits
here. Everything above that section is shared: search, filters, question and area cards,
What's next. So a search or filter change here ships on the map too; rebuild both pages,
and branch on `MAP` only where the map genuinely differs.

## How it stays current (nothing here is manual)

```
analytics-governance.yml, Mon + Thu 11:00 UTC        run ends ~11:19, state PR merges ~11:40
  ├─ event_explorer_snapshot.py  ->  data/event-explorer.json, committed in the state PR
  └─ governance_console_snapshot.py  ->  the console's data file, same PR
        └─ routine "Republish the analytics surfaces", Mon + Thu 12:00 and 13:00 UTC
              ├─ surfaces/event-explorer/build.py  ->  publish to the explorer's artifact URL
              ├─ surfaces/product-map/build.py  ->  publish to the map's artifact URL
              └─ surfaces/governance-console/build.py  ->  publish to the console's URL
```

Each page is checked and published on its own, so a page that is already current never
stops the others.

It fires twice because the merge is reliable but not guaranteed: across the eight runs
measured, the state PR was created 11:12-11:19 and merged 19-26 minutes later. When the
12:00 pass published, the 13:00 pass finds nothing newer and stops, which is the guard
working rather than a fault.

The routine (`trig_01E8wipVnESi9uqoEBWZXFKY`) publishes only when the committed
snapshot is newer than the live page, so a run that fires before the pipeline has
committed cannot replace a newer page with an older one. It must **never** pass
`capabilities` on the publish: the page's stored declaration survives only when that
field is omitted, and replacing it would break the tracking and the feedback button.

## Refreshing by hand

```bash
# from packages/runbooks/scripts/python — needs Databricks, nothing else
uv run event_explorer_snapshot.py --series \
  -o ../../surfaces/event-explorer/data/event-explorer.json

cd ../../surfaces/event-explorer && python3 build.py
```

`build.py` inlines the shared partials from `../shared/` and
fails if any placeholder is left unfilled.

`--series` adds the 9-week sparkline data; without it the rest still builds and the
sparklines read "no data". The builder reads `event_state_assembler.assemble()`.
`build.py` needs no credentials at all.

`data/event-explorer.json` is committed so the page builds with no credentials.
Republish to the **same URL** so the link people already have keeps working.

## Tracking and feedback

The published page has no server, so the trial is instrumented through the artifact
runtime it declares: `db`, `user` (scope `profile`), and `comments` (composer only).

- One document per visit in the `sessions` collection: the viewer's opaque id, the
  snapshot they saw, their searches (query, result count, whether a question matched,
  whether it fell back to closest matches), events opened, questions picked, outbound
  clicks by kind, feedback opened. Read it with the `ArtifactData` tool.
- Memory is the source of truth and the document is its projection, so a visit is one
  `set()` of the whole row — never a read-modify-write counter, which last-writer-wins
  would corrupt.
- Searches are logged on a pause, not per keystroke. Outbound clicks are classified by
  destination rather than by tagging each link, so a link added later is still counted.
- **Rows are readable by anyone in the org who opens the page.** A `db` rule's read
  level can never be stricter than its write level, so a log everyone writes is a log
  everyone can read. The page says so under the usage panel.
- Feedback opens the claude.ai comment composer (`openComposer`), so the page posts
  nothing itself and threads render in the shell. Read them with `ArtifactComments`.
- The usage panel renders only for `isOwner()`. It resolves ids to names at render
  time; names are never written into a row. The `email` scope is not enabled for this
  organization, so there are names but no addresses.
- Outside claude.ai there is no runtime, so `claude.use` is absent and every call
  no-ops. That is the graceful-absence path, and it is why a locally built page looks
  identical minus the feedback button and the panel.

## Journey stages

Questions and events are grouped by the user journey dashboard's stages: acquisition,
activation, retention, revenue, referral, results. Picking a stage shows its intro, its
headline events, its questions, and then its product areas for browsing, and narrows the
events table to it, headline events first; picking one of those areas narrows further.
Each question card carries a Win or Serve label. The product filter applies to questions
and events alike, and Win or Serve also keeps events tagged Shared, since those belong to
both.

- **A question the GP User Journey dashboard already shows links to it**, from the
  hand-kept `DASHBOARD` map in the snapshot builder: "Answered on" when the dashboard
  answers it from warehouse tables, "Partly shown on" when it covers part.

- **A question's stage is declared on it**, as `stages:` in `monitored_events.yaml`. The
  registry rejects a question without one.
- **An event's stage comes from rules**, in `scripts/python/journey_stages.yaml`: areas,
  names and patterns per stage. So a new event in a mapped area lands in a stage on its
  own. An event can sit in several stages; anything no stage claims falls into Retention.
- **Headline events come from the semantic layer** where a governed metric exists
  (activation, retention), so they move when the metric does. Other stages list theirs
  by hand.
- **Activation means contacting voters or constituents**, nothing else. Onboarding is
  acquisition; building a list or reading the campaign plan is retention.
- **Only live events are staged.** Retired events and automated ones (autocapture,
  session and page events, backend jobs, failure signals, navigation clicks) sit in no
  stage, but stay searchable and in the full table.

## Events whose code is not in omni

The provenance walk only reads omni, so an event fired from another repo has no code
record and its card would read "Unknown". `scripts/python/code_sources.yaml` names where
those events come from instead: another repo (the voter guide and other gp-marketing
events), a vendor that sends its own events (Amplitude Experiment), or outside our code
(found in no GoodParty repo). The card then says so. It is wording only: the status stays
`code_unknown`. Add an event there when its source is confirmed; an unlisted event keeps
the plain "Unknown" card.

## Search

People search in sentences and in their own spelling, so the index is not literal:
grammar words are dropped, a joined compound matches a split one (`phonebanking` finds
`Phone Banking`), and a plural matches the singular the data uses. When nothing matches
every word, a second pass returns the closest matches under a banner rather than an
empty page — a blank result here reads as "we do not measure that", which is the one
wrong answer this page can give.

## Things that will surprise you

- **`where_it_fires` does not come from Amplitude.** Govern has it for 2 of 592 events.
  The rest come from `event_anchors.json`, the frozen accepted rows of a one-time
  backfill in September 2026, via the assembler fallback. Events added since have none
  unless Govern does, and nothing drafts new ones (DATA-2718).
- **Product is the tag first, the code path second.** A directory cannot settle it:
  `CreateListWizard.tsx` fires a Win event and a Serve event from the same file. The
  path only fills gaps where no tag exists, never overrides one. 385 of 592 known.
- **`supersession` is prose, not a reference**, and runs in both directions. The page
parses it. 11 of 22 resolve; DATA-2507 is the fix.
- **A caveat is shown on an event only when it names that event.** Attaching every
  caveat from every question an event serves buried one card under four warnings,
  three of them about unrelated subjects.
- **A caveat has two halves.** `headline` in `monitored_events.yaml` is the plain
  sentence everyone reads; `caveats` is the precise prose, one disclosure down, for
  whoever writes the query. A test fails the PR if a caveat has no headline, or if a
  headline carries backticks, file names or ticket ids.
- **The page declares its own charset.** Opened as a saved file there is no
  `Content-Type` header, and every arrow, check and middot renders as mojibake without
  it. Sending someone the file is the whole point of it.
- **Browser or server is derived from the code path**, the only signal we hold, so the
  266 events with a path say which and the other 326 say nothing at all.
- **An event is filed by its `surface:` tag when it has one, and by the nav-label prefix
  of its display name otherwise** (DATA-2532). The prefix files an event by what it is
  called, so renaming one re-files it as a side effect — which is how two DATA-2525
  events moved from Onboarding into Profile without anyone deciding that. The tag makes
  the filing a declaration instead. The prefix stays as the fallback because it groups
  449 of 592 events with no tagging work; 99 events have no prefix at all and sit in
  "Uncategorised" until something tags them.
- **`ANSWERS`, `DASHBOARD` and `USED_BY` in the snapshot builder are hand-kept.**
