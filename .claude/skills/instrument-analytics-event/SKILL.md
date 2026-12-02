---
name: instrument-analytics-event
description: Add a Segment/Amplitude analytics event when building a feature — in the webapp (frontend, via trackEvent) or in gp-api (backend, via AnalyticsService). Decide whether it earns an event, which side fires it, name it per the standard, register it, and fire it. It then hands off to the event-metadata skill to record governance metadata (frontend and backend events alike), and it also handles client events a change removes (routing them to retirement).
---

# Instrument an analytics event

Use when adding or changing something a dashboard might ask about — a new flow, screen, primary button, form submit, funnel step, outcome, async job, payment, or status change — in **gp-webapp** (frontend) or **gp-api** (backend). This skill decides whether the moment earns an event, which side should fire it, names it, registers it, and fires it. It then hands off to the `event-metadata` skill to record the event's governance metadata in Amplitude (step 6); and when a change **removes** a client event, it routes that event to retirement (see "When a change removes an event").

Background: events flow app/api → Segment → Amplitude (and HubSpot). There are two registries:

- **Frontend** — `helpers/analyticsHelper.ts` in gp-webapp: the `EVENTS` map + `trackEvent`.
- **Backend** — `src/vendors/segment/segment.types.ts` in gp-api: the `EVENTS` map, fired through `AnalyticsService.track`.

This file is also read at runtime as a rubric: `instrumentation-gaps.ts`'s gap judge
loads it from `instrumentation_gaps.DEFAULT_RUBRIC_PATH` to decide whether a scanned
surface is a real instrumentation gap. An edit here changes what that judge sees, not
just what a human reads.

Naming and governance are adopted from the Analytics Event Tracking Guide (product-os `processes/analytics-standards.md`, owner: Bryan Levine), which remains the source of truth.

## Procedure

**Before step 1 — is this a pure removal?** If the change only **removes** a frontend `trackEvent` call and adds no new event, skip steps 1–5 (they are addition-oriented and will conclude "nothing to instrument") and go straight to "When a change removes an event" to complete the RETIRE handoff (including its CSV step), then to step 8 (Verify).

1. **Decide whether to instrument.**

   The rule everything serves: **every event must answer a question you would put on a dashboard. If you cannot name the question, do not fire the event.** More events is not more insight; un-asked events are noise.

   **Instrument** these moments:
   - Every distinct stage of a multi-step flow, each fired as a `Viewed` (on entry) and a `Completed` (on advance) — per-stage drop-off is the dashboard question, so instrument the whole staircase, not just the first screen and the final outcome. Any flow with more than one step counts, not just classic onboarding funnels. This holds even when a stage does not change the URL (a wizard, stepper, or modal flow): the root `RouteTracker` fires a page view only on a route change, so URL-stable stages are invisible to it and must be instrumented explicitly. The unit is the stage, not the click: the `Viewed` event must fire every time the user enters a stage, including when they press Back and re-enter a stage they already passed. Sub-interactions inside a stage (field edits, toggles) still follow the skip list below. The Back and Next button clicks themselves are also skipped — the stage transition is captured by the stage's `Viewed` / `Completed` events, not by click events on the navigation controls.
   - Primary calls to action: the main action a screen exists to drive.
   - Outcomes: the user produced the thing the feature makes (a poll sent, a website published). When a flow's final stage both completes the funnel and produces the outcome, fire both — the stage `Completed` (funnel completion) and the outcome event (the thing produced) answer different questions; do not collapse them into one.
   - Blockers and errors that stop a user (they explain drop-off).
   - A step where the user chooses something that changes what the product produces (outreach purpose, tone, template, audience source, AI regenerate, platforms picked) records the choice, not only the step: put it as a property on the event the flow already fires (`Created` / `Completed`), never a new event per option.

   Concrete pattern — a multi-step flow done right (from the live registry): `Onboarding V2` fires `… - {Stage} Viewed` when a screen renders and `… - {Stage} Completed` when the user advances, all within a single route (e.g. `Onboarding V2 - Office Viewed` then `Onboarding V2 - Office Completed`). A purely informational stage with no user decision (a success page, a read-only value-prop slide) is legitimately `Viewed`-only — it presents no action to complete, so omitting `Completed` is correct and does not count as a missing instrumentation. Counter-example to fix, not copy: the `Schedule Text Campaign` wizard fired only `Next` / `Back` / `Submit` clicks, so per-stage entry and completion — and therefore drop-off — are invisible. The fix there is a `Viewed` + `Completed` per stage, not more click events.

   **Capture the core action; let the higher-level metric be derived.** Do not mint separate `Activated`, `Converted`, or `First-Time` events. Activation and conversion are metrics defined on top of the action events above. Which specific action counts as activation or conversion for a product (for example, a poll sent in Win) is a product designation that can change without re-instrumenting, and Amplitude derives first-occurrence-per-user from any event automatically. Your job is to make sure the underlying core action is tracked.

   **Skip** these:
   - Opening or closing a single UI element (a menu, modal, accordion, drawer, tooltip — expand/collapse, show/hide). This covers one element's own state, not progress through a flow: closing a modal is a skip, but advancing to the next stage of a wizard is instrumented (see the multi-step rule above). Exception: opening an AI chat and sending a message are real engagement, not chrome. Track both (chat opened and message sent) so we can see the open-to-send drop-off.
   - In-page navigation with no decision (tab switches, scrolling, carousel arrows). Main navigation destinations are already captured as page views (the root `RouteTracker` fires a Segment `page()` call on every route change), so do not add click events for them unless you need the entry point or source and can name the question it answers. A multi-step flow that advances without changing the URL is **not** in-page navigation of this kind — its stages are captured by no page view and must be instrumented per the multi-step rule above.
   - Hover, focus, mouseover.
   - Anything a page view already captures (route changes auto-fire a `page()` call via the root `RouteTracker`; do not double-track). `RouteTracker` fires only on a route change, so this exemption does not reach the stages of a flow that advance without a URL change — those still need explicit events.
   - A variation that a property could capture instead (one event with a `channel` prop beats one event per channel).

2. **Decide where it fires — frontend or backend.**

   Fire from the **webapp (frontend)** when the browser directly observes the moment: a screen view, a button click, a form submit, a funnel step the user navigates.

   Fire from **gp-api (backend)** when the moment is server truth the client cannot honestly observe:
   - an async or AI job completes (the browser only knows it _started_),
   - a payment or subscription confirms,
   - a webhook lands, or a status changes (compliance, domain, publish),
   - the event needs server-only data, or must be tamper-proof / guaranteed to fire.

   **Do not double-fire.** If the backend owns the outcome, the webapp must not also emit it. Live example from the Serve product (poll results): the webapp fires `Polls - Poll Results Overview Viewed` when the official opens the results screen, while gp-api fires `Poll - Results Synthesis Complete` when the synthesis job finishes in the queue worker. "Did the user look" and "did the job finish" are two different questions — two sides, no overlap.

3. **Name the event.**

   Format: `{Product Area} - {Noun} {Past-Tense Verb}`, in Title Case. Prefer the verbs `Viewed` and `Completed`; reach for `Created`, `Updated`, `Dismissed`, `Blocked`, `Errored` only when those do not fit.

   **One ` - ` separator, and no colons.** The product area is the only prefix. Never add a second segment after a colon, and never name an event after the click: `Pro Upgrade - Upgrade Interstitial Dismissed`, not `Pro Upgrade - Interstitial: Click maybe later`. Whatever the button says belongs in a property (`cta`, `choice`) or in the noun, and the verb says what the candidate did to the noun. Many older events use the `Area - Thing: Click X` shape. It is legacy, not a pattern to copy. Do not rename one just to remove its colon, though: a rename is a supersession that splits the event's history (see `event-metadata`), so it happens only when someone asks for it.

   ```
   Briefing Assistant - Briefing Viewed
   Briefing Assistant - Agenda Submitted
   Polls - Poll Results Overview Viewed
   ```

   - Product area is the navigation area the user is in (frontend) or the domain the work belongs to (backend). Follow the app's navigation as the source of truth for the area name rather than inventing one or leaning on a fixed list; the canonical set is still evolving, so match how the product is organized in the nav today.
   - If it is something the user _is_ or _has_ (officeType, isPro, onboardingCompleted), it is a **user property**, not an event — set it with `identifyUser` (frontend, from `@shared/utils/analytics`) or `AnalyticsService.identify` (backend), not a track call.
   - **Never put the product in the name.** A surface both Win and Serve reach fires one event carrying `product: 'win' | 'serve'`, not two events named `Voter Outreach - X` and `Constituent Outreach - X`. Web events now carry `activeProduct` automatically, so add `product` only where the feature itself decides the product, because `product` feeds the governed outreach exclusions. Two names make every cross-product total a union, and missing one undercounts with no error. This is the analytics half of the Win/Serve vocabulary rule in `docs/product-vocabulary.md`: user-facing copy is mode-keyed, analytics event names are not, because the property carries the distinction instead. `npm run check:serve-vocabulary` does not cover analytics constants, so nothing catches this for you.
   - **Outreach events use the `Outreach -` namespace.** Anything both products fire is `Outreach - {Channel} {Thing}`, with `product:` carrying Win vs Serve. `Voter Outreach -` survives only on the Win-only leftovers that predate this rule; do not add to it.
   - **Before adding a second event, ask whether a property would do.** One event with a property beats N events: N events can go dark one at a time behind a healthy-looking total, which is exactly how three per-channel completion events were lost for a month. Reuse the property the existing charts already filter on rather than forking a second one that means the same thing.

4. **Register it in the `EVENTS` map.**

   The casing rule, both sides: **group keys are PascalCase, the event-name string values are Title Case, and property keys (the object you pass when firing) are camelCase.**

   **Frontend** — edit `helpers/analyticsHelper.ts`. Add the event under its product-area group (create the group if new):

   ```ts
   BriefingAssistant: {
     BriefingViewed: 'Briefing Assistant - Briefing Viewed',
     AgendaSubmitted: 'Briefing Assistant - Agenda Submitted',
   },
   ```

   **Backend** — edit `src/vendors/segment/segment.types.ts`:

   ```ts
   Polls: {
     ResultsSynthesisCompleted: 'Poll - Results Synthesis Complete',
   },
   ```

   ⚠️ **HubSpot caveat (backend only).** That file is load-bearing for HubSpot. Names marked `⚠️ DO NOT MODIFY` trigger HubSpot workflows (email sequences, 10DLC compliance) on the exact string — **never rename one**. Adding a new event is safe; renaming an existing one breaks the integration. Test the full App → Segment → HubSpot path before touching any existing name.

   Always reference the map — never pass a string literal to the tracker. The literal lives in exactly one place.

5. **Fire it.**

   **Frontend** — `import { EVENTS, trackEvent } from 'helpers/analyticsHelper'`:
   - "Viewed" / screen-entry events fire in a `useEffect` so they run once per view, not on every render:

     ```ts
     useEffect(() => {
       trackEvent(EVENTS.BriefingAssistant.BriefingViewed, { briefingId })
     }, [briefingId])
     ```

     In a URL-stable wizard where the stage component stays mounted across steps, a `useEffect` keyed on a value that does not change on Back (or `[]`) will not re-fire on re-entry. Key the `useEffect` on the active-stage identifier (e.g. `[currentStep]`) so the `Viewed` re-fires every time the user enters the stage, including via Back. Avoid `key={currentStep}` on stage components that hold form state — remounting tears down all component-local state (form values, validation, in-flight requests) on every navigation. Reserve `key={currentStep}` only for purely display stages that carry no local state.

   - Action / completion / outcome events fire in the handler, with camelCase properties:

     ```ts
     trackEvent(EVENTS.BriefingAssistant.AgendaSubmitted, {
       meetingDate,
       source: 'upload',
     })
     ```

   `trackEvent` already merges in persisted UTMs and the impersonation flag, and never throws — you do not need a try/catch around it.

   **Backend** — inject `AnalyticsService` (it is a `@Global()` provider, so no module import is needed):

   ```ts
   import { AnalyticsService } from '@/analytics/analytics.service'
   import { EVENTS } from 'src/vendors/segment/segment.types'

   constructor(private readonly analytics: AnalyticsService) {}
   ```

   Fire telemetry fire-and-forget so a Segment hiccup never blocks or breaks the request — pass the user id, the event, and camelCase properties:

   ```ts
   void this.analytics
     .track(userId, EVENTS.Polls.ResultsSynthesisCompleted, {
       pollId,
       durationMs,
     })
     .catch(() => undefined)
   ```

   `await` the call only when the outcome must propagate — e.g. a payment must not be considered tracked if Segment failed. `track` already merges in the user's email/hubspotId context and the impersonation flag.

   **Emailable events — flatten collections into indexed scalar props.** If an event will drive a user email (a HubSpot workflow reads the event's properties to render the template), it must carry **flat scalar** properties, not arrays or nested objects — HubSpot custom-event properties are predefined flat fields and cannot index into an array. So encode a list as numbered scalar keys, not an array of objects:

   ```ts
   // ❌ HubSpot can't read into this
   { topIssues: [{ title, summary, priority }, ...] }

   // ✅ flat, indexed, HubSpot-friendly
   {
     topIssueCount: 5,
     topIssue1Title: '…', topIssue1Summary: '…', topIssue1Priority: 'high',
     topIssue2Title: '…', topIssue2Summary: '…', topIssue2Priority: 'medium',
     // …trendingIssue1Title, etc.
   }
   ```

   Key format stays camelCase: `<collection><N><Field>`, 1-based. Cap `N` at a fixed, documented max (e.g. top 5 by rank) so the property set stays bounded and predefinable in HubSpot, and keep the true total in a `<collection>Count` prop. This applies to **any** event a user email is built from, not just this one.

6. **Record the event's metadata (frontend and backend events).**

   **If this change only removes a frontend `trackEvent` call (no new event is being added),** skip directly to "When a change removes an event" below, complete the RETIRE handoff (including its CSV step), then go to step 8.

   A new event is illegible later without its governance metadata. For a new event, frontend or backend, hand off to the **`event-metadata`** skill, which writes the purpose, status, product tag, and supersession lineage into Amplitude. Pass an ADD payload; you supply hints, it owns the write and the human confirmations:
   - `mode=add`,
   - `event` = the Title Case event-name string you just registered (e.g. `Briefing Assistant - Agenda Submitted`),
   - `purposeDraft` = the one-line question this event answers (you already reasoned about this when naming it),
   - `productHint` = `win | serve | shared` (from the nav area you used to name it),
   - `supersedes` = the event it replaces — **only** if this event explicitly replaces a named one. Never infer a supersession from an unrelated event being removed in the same change.

   Include a `surface:` tag for every new event: the nav label, or the page title for a
   page not in the nav, lower-kebab. It is part of done.

   If this change also **removes** a frontend `trackEvent` call, go to "When a change removes an event" below and complete the RETIRE handoff (including its CSV step), then complete steps 7–8.

7. **Record code provenance (frontend AND backend).**

   Like the metadata handoff above, this step runs for **every** event you
   instrument, frontend or backend. It writes a *provisional* row into the omni provenance
   CSV (`packages/runbooks/scripts/python/instrumentation_data/amplitude_event_provenance.csv`),
   the curated summary of instrumentation-related git events in this repo, read by the
   DATA-1952 monitor. Resolve the PR number once (`gh pr view --json number -q .number` on the
   current branch; omit `--pr` if none yet), then from the repo root:

   ```bash
   npx --no-install tsx scripts/analytics-governance/amplitude-event-provenance-backfill.ts \
     upsert --event "Briefing Assistant - Agenda Submitted" --direction add --pr 1234 \
     --product <win|serve|shared>
   ```

   Pass the product the human confirmed in step 6, not a fresh guess.

   The engine stores the PR as a full link (`https://github.com/thegoodparty/omni/pull/1234`),
   writes today's date and status `present`, and leaves the exact merge SHA blank for the
   periodic git-walk (`packages/runbooks/books/refresh-event-provenance.md`) to fill. The skill is the freshness
   writer; the walk is the truth writer. Do not hand-edit the CSV — always go through `upsert`
   so the file's sort and quoting stay identical to a full walk.

   The warehouse counts an event by the Govern `product:` tag that step 6 writes. The CSV
   `product` is how the analytics guard sees that step 6 ran. The guard warns when a new
   event's row has none; proceed or consciously skip, the warning never blocks.

   If you upserted before the PR existed, re-run the same command with `--pr` once it is
   open. `add` fills an empty `instrumented_pr` and never overwrites one already recorded,
   so the second call is safe and does the right thing.

8. **Verify.**

   **Frontend** (from the repo root):

   ```bash
   npm exec -w packages/gp-webapp -- next typegen
   npm exec -w packages/gp-webapp -- tsc --noEmit
   npm exec -w packages/gp-webapp -- tsc --noEmit --project e2e-tests/tsconfig.json
   npm run lint -w packages/gp-webapp
   ```

   **Backend** (from the repo root):

   ```bash
   npm run verify -w packages/gp-api
   ```

   If an E2E spec drives the flow, assert the event and its choice property with `expectEvent` (`packages/gp-webapp/e2e-tests/src/helpers/analyticsEvents.helper.ts`), so the required E2E check catches it going dark.

   To confirm the event actually reaches Segment, trigger the interaction and watch the Segment debugger — frontend: also the browser network tab for the Segment `t` call; backend: the `[ANALYTICS]` debug logs.

   To confirm the provenance write, `git status` should show the modified
   `packages/runbooks/scripts/python/instrumentation_data/amplitude_event_provenance.csv`
   with exactly the row(s) for the event(s) you touched changed.

## When to skip

- The interaction is on the **skip** list in step 1.
- The event already exists in the relevant `EVENTS` map — reuse it, do not mint a near-duplicate.
- It is a variation of an existing event — add a property instead of a new event.
- It is a user attribute, not an action — use `identifyUser` (frontend) or `AnalyticsService.identify` (backend), not a track call.

## The analytics guard

The local hook runs `scripts/analytics-governance/governance-guard.ts` after edits to event code or a webapp `page.tsx`. The **Analytics Guard** runs for every PR.

**Record intent for each changed event.** Ask the human who requested the change what it does and why, including additions and property changes. Write their reason in `intents:` in `packages/runbooks/scripts/python/monitored_events.yaml` in the same PR. For an addition or ordinary edit, use `added` or `changed`. For a rename, link the old event to the new one with `successor:` and record why the new event is added. Never invent intent. The **Analytics Approval** check also asks for an eligible human's approval when the event feeds an active key metric.

- **An OKR event loses a call site.** The events an OKR counts are the watched legs in
  `packages/runbooks/scripts/python/instrumentation_data/sem/` (a committed copy of the
  semantic layer). Removing, moving to a new file, or unmounting any one of their call
  sites blocks, even if the event still fires elsewhere, because each call site can be a
  separate activity inside the metric. Ask the human what is happening to the activity,
  then add one `intents:` row per metric to `monitored_events.yaml` in the same change:
  `retire_activity`, `successor` (+ `successor:`), `relocated` (+ `route:`), or
  `not_a_change`, always with a reason. Never write a row without the human's reason.
  When the event still fires elsewhere, the suggested row carries
  `intent: <relocated|not_a_change|successor|retire_activity>`: that placeholder, a
  `"<why>"` reason and a `YYYY-MM-DD` date are all refused until replaced with real values.
  **A refactor that moved the call into another file** (a hook, a shared component) is one
  row, no `metric:`: `- {event: "<name>", intent: moved, to: "<file>", reason: "<why>", date: "YYYY-MM-DD"}`.
  The guard's comment pre-fills `to:` when exactly one file gained a call site. It refuses
  the row unless `to:` gained a call site in this change and something imports it. Use it
  only when the moved call is the same activity; if the move changed what the user does
  to fire it, ask the human and write per-metric rows instead.
- **An event's last call site is removed but its `EVENTS` key stays.** Delete the key
  and follow "When a change removes an event" below. If the event in fact still fires in
  a way the guard cannot see, add `- {event: "<name>", intent: not_a_change, reason: "<why>", date: "YYYY-MM-DD"}`
  (no `metric:`) to `intents:` instead; triage reviews it as a guard bug.
- **An event now fires from a different place** (`surface_moved`, a warning, never a
  block). The change stopped the event firing from an area it used to, for example by
  turning its page into a redirect while another page still imports the component.
  Areas are compared by name, so a page that only moves route under the same area name
  (`/dashboard/profile` to `/profile`, both "Profile") does not warn.
  **Relabel, do not rename**: leave the event name in code alone and add the
  `relabels:` row the warning prints to `monitored_events.yaml`, with the human's reason.
  Triage writes it to Govern after merge.
- **A new event has no product label** (`no_product_label`, a warning, never a block).
  Complete step 6 (`event-metadata` writes the `product:` tag the warehouse reads), then
  re-run the step 7 upsert with the same `--product <win|serve|shared>`.
- **A new page fires no frontend event** (`page_without_event`, always a warning, since the
  guard cannot see gp-api events). No webapp event fires from the new `page.tsx`, from anything it renders, or from a
  section layout above it. Events from shared chrome (the org switcher, the 10DLC banners,
  anything the guard traces to five or more areas) don't count, since they fire on every
  page. The guard cannot see gp-api events: if one already records what people do on the
  page, name it in the PR. Otherwise add the event for the main thing a person does there; if the page carries a choice
  that changes what the product produces, put it on the flow's Created/Completed event as a
  property (the "Instrument these moments" list in step 1).
- **A new webapp event has no E2E assertion** (`no_event_assertion`, a warning until the
  DATA-2861 block date). No spec under `packages/gp-webapp/e2e-tests/` calls
  `expectEvent('<name>', ...)`. Add the assertion to the spec that drives the flow
  (`packages/gp-webapp/e2e-tests/AGENTS.md`, "Assert the events a flow fires"). If no
  spec reaches the flow, say so in the PR body. Backend events are exempt: the E2E helper
  only sees browser `trackEvent` calls.
- **A new choice is not recorded** (`choice_not_recorded`, a warning only, CI only). A
  model judges each changed webapp file that adds something choice-shaped (a picker,
  `onSelect`, an options list): is it a choice that changes what the product produces, and
  does the chosen value reach a property on a fired event, frontend `trackEvent` or gp-api
  `analytics.track`? Sort, filter, tabs and view toggles are not choices. Put the value on
  the flow's Created/Completed event, as robocall does with `purpose`. The local hook does
  not run this check; it needs the model key, which only CI has.

Before finishing any change that touches events, run it yourself:
`npx --no-install tsx scripts/analytics-governance/governance-guard.ts check --base "$(git merge-base origin/main HEAD)"`.
To verify committed PR changes and their ledger entries, add `--head HEAD`. Exit 2 means the report lists a blocking finding. Exit 1 means the guard could not run. CI blocks in either case.

## When a change removes an event

Delete the event's `EVENTS` key in the same change. The analytics guard blocks a PR that leaves it.

If the change you are working on **removes** a `trackEvent` call (a frontend/client event is being deleted), that event still reads as in use in Amplitude until its metadata says otherwise — and "no recent data" alone cannot tell an intentional removal from a silent break. So when you see a client `EVENTS` entry / `trackEvent` literal being deleted:

1. Confirm with the human that it is an intentional removal, and ask the human for a one-line reason (e.g. "feature removed", "replaced by new flow"). Block until they supply it — the handoff path trusts the incoming `reason` and will not re-prompt for it.
2. Hand off to the **`event-metadata`** skill with a RETIRE payload: `mode=retire`, `event` = the removed Title Case event-name string, `reason` = the one-line reason the human gave. `event-metadata` stamps `not in use` with the date and PR.
3. Record the removal in the provenance CSV (frontend AND backend), regardless of whether
   the metadata handoff applied:

   ```bash
   npx --no-install tsx scripts/analytics-governance/amplitude-event-provenance-backfill.ts \
     upsert --event "Briefing Assistant - Old Event" --direction retire --pr 1234
   ```

   This stamps today's `retired_date` + PR link (creating the row if the event predates the
   CSV), flipping its derived status to `removed`. The exact merge SHA is left for the git-walk.

Adds and removes are **independent**. A removal happening in the same change as an addition does _not_ mean the new event supersedes the removed one — only treat it as a supersession if the human explicitly says so (handled by the add's `supersedes` hint in step 6, not by pairing them automatically).

## Record a new trap

If registering or retiring an event revealed a trap in the governance tooling — the
provenance walk recording something other than what its column name suggests, a
retirement that the monitor would read wrong, an event shape the call-site counter cannot
see — add a one-liner to `packages/runbooks/books/analytics-governance-gotchas.md`: the
symptom, the mitigation, and a Status of `invariant` or `state · as-of YYYY-MM`. Put the
full explanation in the owning book (`refresh-event-provenance.md` for the walk and its
columns, `monitor-analytics-event-health.md` for the status model) and link it rather than
restating it. Skip if the symptom is already a row.

## Common mistakes

- Firing a server-truth outcome from the frontend, or double-firing it on both sides — the browser only sees a job _start_; let gp-api emit the completion.
- Renaming a backend event marked `⚠️ DO NOT MODIFY` — it breaks the HubSpot workflow that triggers on that exact string.
- `await`-ing a non-critical backend `track` and letting a Segment hiccup block or fail the request — use `void … .catch(() => undefined)` for telemetry.
- Passing a string literal to `trackEvent` / `track` instead of an `EVENTS` entry — defeats the single source of truth and drifts the catalog.
- A colon or a `Click X` in the name (`Pitch: Click join`). Name the noun and what happened to it (`Pitch Completed`), and put the button in a property.
- Minting a new event for what is really a property (one event per outreach channel instead of a `channel` property).
- Wrong casing — group keys PascalCase, event-name values Title Case, property keys camelCase.
- Firing a "Viewed" event on every render instead of once in a `useEffect`.
- Tracking something page views already cover, or a moment no dashboard question depends on.
- Skipping the intermediate stages of a wizard or stepper because the URL did not change — `RouteTracker` fires only on route changes, so URL-stable stages are invisible to page views and need explicit `Viewed` / `Completed` events.
- Putting an array or nested object on an event that drives a HubSpot email — flatten the collection into indexed scalar props (`topIssue1Title`, …), see step 5.
