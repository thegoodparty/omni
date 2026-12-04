# Analytics Governance Gotchas

Recurring traps in analytics-event governance, as a symptom table. Read this before
ruling on a flag, a retirement, or a coverage number — every row here is a signal that
already misled someone into a confident, wrong verdict.

## Quick reference

- **What this is:** a symptom → mitigation index. Where a book already explains a trap
  properly, the row carries the **symptom** and links there rather than restating it, so a
  fact lives in exactly one place.
- **How to use it:** scan the Symptom column for what you are seeing, then follow the
  mitigation.
- **Who reads it:** you read all of it; the two judges inside the scheduled run read only
  the **Judgment traps** table. `governance_gotchas.py` slices between the
  `<!-- judge-input -->` markers and pastes just that into the system prompt of the gap
  judge (`instrumentation_gaps.py`) and the digest tier judge (`digest_triage.py`), both of
  which rule before any human sees the digest. So a row above the marker changes the
  automated assessment; a row below it is reference for whoever is investigating. Put a row
  in the judge table only if it changes a verdict, keep it short, and never write anything
  there you would not want an automated ruling leaning on.
- **Who writes it:** only a human-in-the-loop session — the
  `/triage-instrumentation-gaps` review proposes rows and the reviewer approves them. The
  scheduled runs read this file and never write to it.
- **Maintenance:** when you hit a new trap, add a one-liner here; put the full explanation
  in the owning domain doc.
- **When a fix ships, DELETE the row. Never mark it fixed.** A row saying "fixed
  2026-10" still costs prompt tokens on every scheduled run and still makes a reader stop
  and think about a problem that no longer exists — the worst kind of stale doc is a
  warning about something already repaired, because it sends someone to investigate
  something fine. Git history keeps the story. Deleting the row belongs in the same PR as
  the fix.
- **Every `state` row names the OPEN ticket that will kill it.** That is what makes the
  row deletable later: no ticket means nobody owns the fix, so the row sits in two judges'
  prompts forever. A row whose ticket has closed without the fix landing is worse than no
  row — it looks owned and is not. If you cannot name an open ticket, file one or say
  "no open ticket" in the row so it is visible.
- **Write the mitigation as a decision rule, not a description.** Two automated judges read
  this file and each one only makes a single decision: the gap judge says "is this surface
  missing an event", the digest judge says "how alarming is this item". A row that only
  describes a phenomenon changes neither. A row that says *what to conclude differently
  from the same evidence* changes both. So phrase it as the instruction — "an absent
  tracking call is weak evidence, not proof", "this status only means a taxonomy row
  exists, so do not read it as a break" — and name the evidence the reader is looking at
  when the trap applies.
- **Name rows in the words a searcher would type, not ours.** This file exists because the
  traps were already documented and nobody found them — the two-stage removal behind rank 2
  is explained precisely in `refresh-event-provenance.md`, and a search for "gotcha",
  "pitfall", "false positive" or "known issue" returns none of it. So a row's Gotcha cell
  names the *symptom*, and when the owning doc uses internal vocabulary (a rank, a status
  name, a cause key), add the plain words to that doc as well. A file nobody can find is
  the failure this one was built to fix.

## Reading the Status column — these are not all permanent

- **`invariant`** — a structural or methodological truth that does not drift (a property of
  the data model, a limit of a detector, a rule of evidence). Trust it.
- **`state · as-of YYYY-MM`** — a code- or data-state fact with a shelf life. Treat it as a
  **hypothesis to re-verify**, not a standing truth; the older the as-of date, the more
  suspect. Some rows are designed to become false when a fix ships. The as-of date is the
  last point the fact was confirmed.

Dates are month-granular on purpose (no false precision). Nothing re-verifies the `state`
rows automatically yet — see **Follow-up** at the bottom.

## Judgment traps — what to conclude differently from the same evidence

Everything between the markers below is pasted into both judges' system prompts on every
scheduled run (`governance_gotchas.py`). A row earns its place here only if it changes a
verdict someone is about to reach. Keep them short: this is prompt weight twice a week.

<!-- judge-input:start -->

| Gotcha | Symptom | Mitigation | Status |
| --- | --- | --- | --- |
| **`call_site_count` blank is not zero** | An event shows no call-site count and reads as "nothing calls this" — or a blank is counted alongside the zeros as evidence of removal. | Blank means **no resolvable key-path**, zero means a resolved key-path with no references. The walk writes null, never zero, for the blank case precisely so it is never flagged; do not collapse the two when reading the CSV yourself. 91 of 502 live rows are blank, and the split matters: only **4** were ever found in code (dynamic dispatch, or fired from outside this repo — vendor autocapture, gp-marketing); the other **87** have no `instrumented_date` at all, so they are never-built names, which the monitor reads as `code_unknown`, not an instrumentation signal. Columns: [refresh-event-provenance.md](refresh-event-provenance.md). | state · as-of 2026-09 |
| **Zero call sites while firing normally is a removal the walk could not date** | A flag where provenance says zero call sites but the event is active with no anomaly. It reads as a broken counter or a live event. | Treat it as a rank-2 `call_site_removed@unknown` flag, not a counter bug (DATA-2721). Old app versions keep sending an event after its code is deleted, and when the provenance walk cannot date the removal the cause reads `unknown`. Confirm with `last_seen` and a search for the leaf key before retiring: a reference shape the counter cannot see looks identical. Triage: [monitor-analytics-event-health.md](monitor-analytics-event-health.md) § Rank 2. | invariant |
| **"Still in the code" and "call sites removed" are not a contradiction** | An event sits under `call_site_removed` (rank 2) with an empty `retired_date`, or a page reads "still in the code". The two look like opposites and one gets dismissed as a bug. | Removing an event is **two stages**, and these columns report different ones: the call site goes first (`call_site_count` 1+ → `0`), the name in the registry second (`retired_date` set, and the count goes **empty**, since there is no key-path left to count). **They can never both be set**, so a zero count beside an empty `retired_date` is a half-finished removal, not a conflict. **Never read an empty `retired_date` as evidence the instrument is live** — `classify_status` does exactly that, so every stage-1 event reads active/dormant and can never reach `retired` (the blind spot rank 2 closes, DATA-2046). Stage counts and the worked example: [refresh-event-provenance.md](refresh-event-provenance.md). | invariant (shape) |
| **A 30-day window straddling a dated change reads as traffic after that date** | A freshly retired event looks like it is still firing post-retirement (`orphaned_firing`, rank 1). | The shape recurs on every date column, and only `retired_date` is gated (`ORPHAN_GRACE_DAYS`, DATA-2140). Before reading a 30-day count as activity after date D, confirm a gate covers **that** column. A gate can also be too short: `ORPHAN_GRACE_DAYS` is 2, and a deleted page keeps firing from stale open tabs for longer. Content Builder fired 2.6 days after #1788 merged and read as `orphaned_firing` for the rest of the window, so check `last_seen` against the merge time before calling a retired event live. | invariant (shape) |
| **The rolling baseline absorbs a sustained break** | `detect_anomaly` goes quiet on an instrument that is still dead: after ~4 broken weeks the broken level *is* the baseline, so the alarm switches itself off. This is how a wrong OKR ran quiet for a month. | Good cliff detector, bad liveness guard. The latch (`okr_latch.py`, DATA-2421) holds the finding open against a fixed pre-break reference — but **only for legs declared in the semantic layer**. For anything else, "no anomaly" is not "healthy": read the weekly series against a pre-break level, not the trailing mean. **The latch is also blind to an old break:** it only compares against the four weeks before now inside a 63-day window, so a leg that broke before the latch first watched it, or more than nine weeks ago, reads as steady and never latches (`okr_latch.py`, accepted limitation; such breaks are left to audit). Worked case: `activated_serve_users` read flat from mid-March 2026 on its one event, `Serve Onboarding - SMS Poll Sent`, and showed only as `dormant_elevated`, never as `okr_anchor_dormant`, because the break was older than the latch's window. The drop was real usage, not a broken event, and the metric was redefined in DATA-2609. So no OKR warning is not evidence an OKR is sound. | invariant |
| **A rename declared in Govern that was never shipped in code** | Live events read as dead and point at successors that have never existed, and the two halves surface as unrelated causes — old names under `orphaned_firing`, new names under `code_unknown` — with nothing connecting them. | Found live 2026-09-23 on three outreach events, flipped to `not_in_use` naming successors with no code provenance, while the old names were still firing hundreds of times a month. **The write path is now guarded** — DATA-2574 (PR #2217) makes `event-metadata` refuse `not in use:` alongside a successor that lacks provenance *or* has never fired, and default a predecessor to `in use` (lineage only) when either half is missing. **Detection is still absent:** nothing reads supersession prose backwards, so records written before that guard, or outside the skill, stay invisible and surface as two unrelated causes. So a `not in use` + successor declaration still has to be checked by hand against the successor's provenance and firing (no open ticket: DATA-2573 closed 2026-09-29 with this unbuilt). | state · as-of 2026-09 |
| **A surface with no visible tracking call can already be instrumented** | A code snippet shows no `trackEvent` / `.track(`, so the surface reads as a gap. It fires anyway, one hop away or under a name the detector does not know. | The gap sweep's `has_tracking_call` matches only `trackEvent(`, `AnalyticsService` and `.track(`. Verified against those patterns: a private wrapper (`this.tryTrack(...)`, which fires `Voter Outreach - Campaign Approved`) and a raw event-name string passed to a local helper both read as **untracked**. `tracked_in_hook` covers the hook edge only — one hop, `use*` imports, and nothing else. **So an absent tracking call is weak evidence, not proof:** before confirming a gap, weigh it against the surface's own wording and treat a wrapper-shaped call (`tryX`, `emit`, `log`) or a bare `'Product Area - Action'` literal in the snippet as instrumentation the detector missed. Causes catalogued in DATA-2427. | invariant |
| **A surface's tracking can live in what it renders, the shell around it, or nowhere because it never renders** | A wizard, gate or chat surface reads as a gap because its own file has no tracking call, and the gap names stages a child or shell already reports. | Before confirming, check three places the surface's own file does not show. **Children:** a rendered component that fires its own Viewed/Submitted covers that stage (`ElectionFilingForm`, `ProUpgradeFlow`, `PinDialog` each do). **Shell props:** a shell that fires on the caller's behalf covers every stage passed to it (`OutreachFlowShell` fires `Voter Outreach - Flow Step Viewed` / `Completed` for any caller passing `channel` + `trackedStep`). **Reachability:** a surface nothing imports or links to is not a gap, whatever it lacks (`AiChatSurface` has no importer; `/dashboard/race-opponent/self-research` is a route nothing links to). Any one of these means instrument only the remainder, or nothing. 2026-09-30: of six accepted gaps in DATA-2594, four were wholly one of these and a fifth partly. | invariant |
| **A disabled check is indistinguishable from a passing check** | Everything reads green and nothing is being checked. Three OKR metrics were reported off instruments that do not fire, while a guard that would have caught it sat silently disabled by an import error. | A guard that fails open reports the same thing as a guard that passes. Before trusting any green signal as coverage, confirm the check actually ran and actually evaluated something — a non-zero count of things examined, not just the absence of a failure. Same shape as the empty backend queue above (DATA-2343, closed 2026-09-17). | invariant |
| **Retirement declared from absent data** | An event with no recent fires is called dead, and the status write makes that official. | Absent data is not removal. Call an event retired only with **code-removal proof** — the commit or PR that deleted the call site — or a `retire_activity` / `successor` row in `intents:`, which records the author's intent at merge, and embed it in the status write. Propose-and-confirm flow: [monitor-analytics-event-health.md](monitor-analytics-event-health.md) § Rank 2. The inverse is the unshipped-rename row above. | invariant |
| **A quiet event on a page that still works is usually a rare action, not a break** | A `dormant` or `dormant_elevated` event reads as broken because nothing fired in 30 days. | Check a sibling event on the same page before calling it broken. If the sibling fires, the page is live and the event is rare by design: a choice few users make, an optional step, an error condition. On the 2026-09-28 run, 5 of 10 `dormant_elevated` events were exactly that. Only call it a break when the page is live, the trigger is common, and the event alone has stopped. | invariant |
| **A call-site count of 1 or more does not mean the code can run** | An event has a live call site and stopped firing, so it reads as a break. | The counter counts references in the code, not whether the component that holds them still renders. A call site inside UI that is hidden or no longer mounted counts the same as a live one. Before calling it a break, confirm the component is reachable. `Dashboard - Campaign Plan: Campaign Manager Clicked` kept a count of 1 inside a bottom bar that has not rendered since 2026-07-27. | invariant |
| **An event's name says where it fires, and can be wrong** | An event is read as belonging to a surface because of its name prefix, while it actually fires from a different page that imports the old component. | Read the event's `surface:` tag and `fires_on:` before its name. A prefix is evidence of where the event fired when it was named, not where it fires now; `surface_drift.json` lists the events whose code reaches a different area (DATA-2531). | invariant |

<!-- judge-input:end -->

## Known tooling defects and process rules — reference, not judge input

Deliberately **outside** the judge markers, and deliberately not deleted. Two kinds of
row live here:

- **Tooling defects awaiting a code fix.** A judge cannot route around these — the fix is
  a Python change, and until it ships the row exists so nobody re-investigates a known
  bug. Telling a judge about them would spend prompt weight on something it cannot act on.
- **Process rules for whoever is doing the investigating.** They bear on reading git
  history, checking a system of record, or scoping an approach — none of which a judge
  does. They are here because they have cost real rework, and the human path reads this
  file too.

| Gotcha | Symptom | Mitigation | Status |
| --- | --- | --- | --- |
| **A ruling on some events in a cause cannot be stored** | The console lets you ticket events picked out of a cause, and they come back next run. | Nothing silences a flag. An `event:` row in `dismissed:` is a watchlist-proposal rejection and silences no flag. So a per-event "fine for now" has nowhere to land: it goes in the PR body and the digest raises it again. No open ticket: DATA-2588 was closed unbuilt on 2026-10-01, since only a handful of events a run needed it. | state · as-of 2026-10 |
| **An event's name can describe something it never measured** | A metric or a question is built on an event because of what its name says. | Read what actually fires it, and check a property breakdown, before building on it. `Account - Pro Subscription Confirmed` reads as a purchase, but all 225 prod events since July 2025 were staff-granted Pro; the Stripe webhook path never fired once. Paid upgrades are `pro_upgrade_complete`. | invariant |
| **Three of the five backend gap-detector patterns match zero gp-api code** | The backend gap queue looks clean. It is blind: of 47 entries in `instrumentation_gaps.json`, exactly one is an `api_job`. | The patterns were written against a NestJS + BullMQ idiom gp-api does not use. Confirmed against `packages/gp-api/src`: `@Processor(`/`@Process(` and `@Post('…webhook')` match nothing, `.process(` matches 2 files (one a test), and only the status-transition pattern (`status: 'COMPLETED'` / `'FAILED'` / `'REJECTED'` / `'APPROVED'`) really fires. The tell is vocabulary: gp-api's one Stripe webhook route is `@Post('events')` under `@Controller('payments')`, so "webhook" never appears in the path. Meanwhile 40 gp-api files import `AnalyticsService`, so backend instrumentation exists — the sweep just cannot see what is *missing* it. Never read an empty backend queue as coverage (DATA-2560, open). | state · as-of 2026-09 |
| **The ticket is not the system of record** | "Nobody approved this", "this is not merged", "this is still open" — read off a ticket, a PR description, a handoff brief, or an earlier summary, all of which are narratives about state written at a moment and go stale silently. | Check the system that owns the fact: `gh pr view <n> --json reviews` for approval, `gh pr list --state merged` or `git log origin/main` for merge state, the live status fetched now for openness. 2026-09-28, DATA-2422: the ticket said five rule halves were pending, so a decision was taken on their behalf — the business group had approved on GitHub the previous day, and both the PR review list and that week's work log said so. **Never put a decision to a human whose premise is an unverified negative**; verifying it is part of forming the question, not a follow-up. | invariant |
| **Planning an approach before probing the real inputs** | A design that is obviously right on inspection, and fails on most real data. The gap-sweep's obvious scope-walk failed on 59% of inputs. | Probe the actual repo or dataset against the candidate approach before writing the plan, and report the hit rate. A plan validated only against reasoning costs a full build to disprove (DATA-2539, done — PR #2164). | invariant |
| **One search is not evidence** | A pickaxe or grep on one identifier returns nothing, and the clean negative reads as proof the thing is absent. A wrong guess at the spelling is indistinguishable from absence. | A negative is not evidence until a second, differently-shaped method agrees. Search the **value**, then the **reference** (constants, aliases, lookup tables, nested groups), then the **tree before the change** (`git grep <term> <sha-before>`, then `git log --diff-filter=D`). When a negative contradicts other evidence — "no call sites since April 2025" against 1,471 fires a month — the negative is wrong until proven otherwise. Dynamic dispatch defeats a literal search outright. Two sightings on 2026-09-29: a pickaxe on `ScheduleTextCampaign` nearly produced a wrong verdict on 14 live events whose call sites referenced the nested `ScheduleCampaign` group (DATA-2546); and a search of the docs for "pitfall / trap / gotcha / known issue" returned nothing an hour later, because the section that documented the trap was headed "Rank 0 — counter blind spot". **The same rule applies to searching prose, and the artifact is as much at fault as the search** — hence the plain-word alias line now in that book. | invariant |
| **The PR cited as removal proof added the event instead** | A Govern retirement cites a PR that touched the event's registry line, so it reads as proof of removal. | Check the diff direction before writing: the proof PR must delete the name (`git show <sha> -- packages/gp-webapp/helpers/analyticsHelper.ts`, look for a `-` line), and provenance `retired_pr` should agree. Then read the event's live description in Amplitude: an `intent_divergence` flag can come from a snapshot taken before a Govern write already made had reached the warehouse, in which case there is nothing to write. 2026-10-05: the handoff cited #1962, which added five Pro Upgrade events; #2342 removed them, and their Govern status was already correct. Since #4215 (2026-12-02) a removal carries a dated `retire_activity` intent record naming its PR, so the diff check matters only for removals that predate the ledger. 2026-12-03: four #2953 events were already `not in use` in Govern since 11-22; the warehouse copy of Govern had been frozen since the Airbyte pause (newest load 2026-11-17, DATA-2840), so every Govern write since then reads as missing. | invariant |
| **A surface relabel proposes one product's name for a page both products share** | The surface queue offers to relabel an event under a Win nav label ("Voter Data", "Profile") because the route maps to that menu item, and the event also fires for Serve on the same route. | Before accepting, check the event's `product:` tag and whether the route has a mode-keyed label (`contactsLabels.ts`, `navLabels.ts`). A `product:shared` event on a shared route cannot take either product's noun, so dismiss the relabel with that reason; `surface_options` listing two slugs for one area is the tell. 2026-10-19: 15 Contacts events and `Settings - Personal Info: Click Upload` were proposed as Win areas (DATA-2531). | invariant |
| **An accepted relabel names an event Amplitude has never seen** | A Queue D row is accepted, then `event-metadata` finds the event in neither project, so there is nothing to relabel. | Before accepting, check the event exists in prod (`get_amp_taxonomy` action `events`). If it does not, leave the row accepted until it fires; a display name set on a never-ingested event lands on the plan entry instead (see event-metadata, Mode: RELABEL). 2026-12-03: `Campaign Story - Rewrite Limit Reached`, accepted earlier, was absent from both projects. | invariant |
| **A PR blocked by the Analytics guard** | The Analytics Intent check fails or its PR comment says an OKR event lost a call site or an event is "removed but still listed". | Read the comment: it carries the exact fix. Every added, edited, renamed, moved or removed event clears only with a new dated intent file in `docs/analytics-intents/` added in that PR, with the human's reason; a dead listing also clears by deleting the `EVENTS` key. A call moved into another file (a hook, a shared component) is one `moved` record naming that file, which the guard verifies against the code (DATA-2606). If the guard is wrong, the record is `not_a_change` and triage reviews it as a guard bug. The OKR legs come from the merge base, so editing the PR's own sem copy does not clear a block. A guard that crashed fails the check and says so in the PR comment, cc'ing the alert handle; that is a guard bug, not something the PR can clear. The guard is `scripts/analytics-governance/governance-guard.ts`; design: DATA-2432, widened in #4215. | invariant |
## Follow-up

No scheduled freshness check: it was dropped in the November 2026 backlog groom, since it
added code while DATA-2598 is shrinking it. What stays is a test tying each console caveat
to the row it restates, which DATA-2725 carries. Re-check a `state` row before acting on it;
the as-of date is the last time anyone did. (DATA-1960 is the same idea for gp-data-platform's own gotchas file.)

## Cross-references

Owning docs carry the full explanations:

- [monitor-analytics-event-health.md](monitor-analytics-event-health.md) — the status
  model, severity ranks, and the rank-2 triage flow.
- [refresh-event-provenance.md](refresh-event-provenance.md) — the provenance walk and the
  CSV's columns.
