# communityIssues

Serve-side community-issues feature. Ingests a ranked list of civic issues
from an background agent, surfaces them to elected officials, and lets them
prioritize issues into their elected-office priority list.

This module is the consolidation of two earlier ones: the dead campaign-side
constituent-issue tracker (deleted, it had no consumers) and the Serve issue
feed that was briefly named with a "Feed" suffix to avoid the collision —
renamed onto this clean name once the dead module was removed.

## Key files

| File                                           | Purpose                                                       |
| ---------------------------------------------- | ------------------------------------------------------------- |
| `communityIssues.module.ts`                    | NestJS module; exports nothing (consumers import the module)  |
| `controllers/communityIssues.controller.ts`    | HTTP routes under `/v1/community-issues`                      |
| `schemas/communityIssues.schema.ts`            | Zod DTOs and response schemas                                 |
| `services/communityIssue.service.ts`           | Root service; owns the artifacts' persist path (`onArtifact`) |
| `services/communityIssueUpsert.service.ts`     | Upsert logic for artifact rows                                |
| `services/communityIssueRead.service.ts`       | Read queries (list, detail)                                   |
| `services/communityIssuePrioritize.service.ts` | Prioritize / de-prioritize an issue                           |
| `services/communityIssueDispatch.service.ts`   | Dispatch AI agent runs per org slug (cohort + self-serve)     |
| `services/communityIssueSeed.service.ts`       | Preview/dev-only deterministic seeding for e2e tests          |
| `services/communityIssueStarter.service.ts`    | Quick starter top list for Serve onboarding (web research)    |
| `communityIssueBucketing.ts`                   | FNV-1a bucket assignment (deterministic slug → list)          |
| `communityIssueArtifact.validation.ts`         | Zod validation for the published issue artifact               |
| `trendingIssuesAgent/`                         | `trending_issues` on gp-api's own agents (see below)          |
| `topCommunityIssuesAgent/`                     | `top_community_issues` on gp-api's own agents (see below)     |

## Prisma model

`CommunityIssue` — accessed via `this.client.communityIssue` / `tx.communityIssue`.
Enum types: `CommunityIssueList`, `CommunityIssueCategory`, `CommunityIssuePriority`.

`firstWin` (`FirstWinHorizon`: weeks, months, year_or_more), `firstWinSource`
and `recapLine` feed the welcome's Priorities cards
(`priorities/AGENTS.md` § The welcome's one focus). The starter search writes
them. A full run writes none and its upsert leaves them alone, so a starter
row it carries keeps its values and a row it adds has none until the next
onboarding start rates it.

Related fields on other models:

- `Priority.sourceCommunityIssueId` + `PrioritySource.community_issue`
- `MeetingBriefingItemLink.communityIssueId`

## HTTP routes

All routes under `@Controller('community-issues')` → `/v1/community-issues`.

- `POST /dispatch` — `M2MOnly`; dispatches both agents for
  a list of org slugs (`dispatchForCohort`). Ops/cohort path.
- `POST /self-dispatch` — authenticated user; dispatches one agent
  type (`{ type }`) for the caller's own elected-office org
  (`dispatchSelfServe`). Staff-only: rejects with `403` unless the caller's
  email ends with `@goodparty.org`. Same in-flight gating as the cohort path. Backs the staff-only buttons on the Serve Community Issues page.
- `POST /seed` — `@UseElectedOffice()`; deterministic test seeding for the
  caller's own org. Persists issues through the real `upsertFromArtifact` path
  (one COMPLETED `AgentRun` + artifact per list) plus optional related
  `MeetingBriefing` links — no S3 / SQS / agent run. **Disabled on qa/prod**
  (`OTEL_SERVICE_ENVIRONMENT`), so it's reachable only on local/test/preview/dev.
  Exists for the gp-webapp Community Issues e2e suite, which runs against the
  per-PR preview stack (and dev post-merge).
- `POST /dispatch-if-needed` — any authenticated user; self-serve landing
  catch-up (`dispatchIfNeeded`). Dispatches both agents for the
  caller's own org if not already in flight, skipping the
  inactivity gate (landing already proves activity) but applying a freshness
  gate: a list whose last completed run is within `INACTIVITY_THRESHOLD_DAYS`
  is left alone. That window is intentionally the same constant the cron uses
  to stop dispatching for an inactive user, so an active user (kept fresh by
  the cron) never re-triggers on landing, and a returning user whose issues
  went stale while they were away regenerates immediately. Distinct from
  `self-dispatch`, which is staff-only and single-type.

- `POST /:id/dismiss` — `@UseElectedOffice()`; stamps `dismissedAt` so the
  official stops seeing the issue on Priorities and Community Issues.
  Idempotent (the first stamp wins), `404` for another org's issue. Only the
  official sets it: the upsert never touches the column, so a refresh that
  carries the issue's id keeps it dismissed, and archive-by-omission skips a
  dismissed row, so a run that leaves it out cannot archive it and later
  recreate it as a new row. Both agent prompts tell the model to leave a
  `dismissed` issue out of its output and never recreate it, so it takes no
  slot. Since a dismissed row stays live with its old rank, every reader of
  the top list that is not this service filters `dismissedAt: null` too (the
  Priorities onboarding options, focus cards and focus rating, and the
  refresh emails). The meeting briefing agent gets `getLiveCommunityIssues`,
  which leaves dismissed issues out, under the same tool name. The list and detail reads report
  it as `dismissed` and do not filter on it, because the top-issues agent
  reads the list through the same service: an issue missing from its view
  would come back as a new, undismissed row. The webapp filters instead, and
  so does the Chief of Staff's `read_community_issues` list
  (`CommunityIssueReadAdapter`), so the assistant stops raising them.

- `POST /onboarding` — `@UseElectedOffice()`; called by Serve onboarding the
  moment the office is on the org (on load for a prefilled or resumed
  official, right after the office PATCH for a net-new one). The route has
  no flag of its own: the stepper calls it only while `serve-citizen-panels`
  is on (it feeds the priorities step that flag gates), and the warm welcome
  (behind `serve-warm-welcome`) calls it for every winner it opens for. Each call costs about $1-2, so an official whose office
  already has issues they ran on (`hasWinIssues` on
  `GET /v1/elected-office/mine`, from `PrioritiesService.officesWithWinIssues`:
  the same campaign source `seedFromWin` copies) is held back until they answer
  "I'm an elected official" and move past that question. Someone who picks
  "still campaigning" or "just testing" never triggers it in that case. Called before the PATCH it would find no serve context and
  write nothing, so the client waits for the saved office, not the pick.
  **It queues `communityIssueOnboarding` and answers `{ queued: true }`**: the
  job writes up to 5 starter `top_community` issues from one grounded web
  research pass (`WebGroundedCompletionService`, AgentCore Web Answer)
  and one structured `LlmService.jsonCompletion` call on
  `WEB_RESEARCH_MODEL` (skipped if the org already has a top list), each with a
  first win and a recap phrase, then calls
  `onElectedOfficeCreated` to dispatch the full runs. For an office that came
  from a win it also runs `PriorityFocusRatingService.rateForOnboarding`
  beside the starter search (resolved through `ModuleRef`, since importing
  `PrioritiesModule` here would close a cycle through `ElectedOfficeModule`):
  a second search that rates what the winner ran on, see
  `priorities/AGENTS.md` § The welcome's one focus. The work moved off the
  request in ENG-11702 because the search took longer than a mobile browser
  held the fetch open, then retried into the same handler. Research is capped
  at 90 seconds and its structured extraction at 30, and the priorities step's
  own poll of `GET /v1/priorities/onboarding` (three minutes) is what shows
  starter issues that land after the list first loads, so it needs no count
  from this route. That read also answers `searchPending`, the
  job's own state (`JobsService.getJobState` on the org-slug key, read by the priorities service as waiting, retrying or running), so the
  step says "searching" for as long as the queue still has the work and only
  reports nothing found once the job is over, however long it waited. The job
  is keyed by org slug, so a client that retries and the tasks a burst lands
  on queue one job, not one paid generation each; that key is what prevents a
  duplicate generation, not a concurrency limit. The queue does run 15 of them
  per task, so one slot does not queue every burst behind the research while
  each official waits. Onboarding creates the
  office before it has a position, so the create-time dispatch finds no serve
  context and skips; with the flag on, this is the dispatch that actually
  fires for those users.

## Both lists run in gp-api

`trending_issues` and `top_community_issues` are each an `AgentRun` with
`agentName` set to the type (`src/agents/AGENTS.md`). `startRun` in the dispatch
service is the one dispatch path. Signup and in-flight gates check native work;
landing freshness and the refresh status also read native runs. The
`topCommunityIssuesDaily` 28-day bucket and the `trendingIssuesDaily` 7-day one go
through the same `startRun`.

`OrganizationLegacyAgentCoverage` preserves signup completion separately for
`top_community_issues` and `trending_issues`, including completions with no
result rows. Signup checks only the matching type's completion stamp under the
same org/type advisory lock. A completion blocks a same-office retry. This read
is signup-only; manual, landing and scheduled dispatch never use it.

A separate fallback survives for orgs whose list was last refreshed before the
migration: an org with no `AgentRun` for a type is judged by its own
`CommunityIssue` rows instead — the newest `updatedAt` among its non-archived
rows on that type's list that an ingest wrote (`lastRefreshedRunId` set, so
onboarding's starter rows do not count as a refresh; every ingest stamps
`lastRefreshedRunId` on every row it keeps, which bumps `updatedAt`, unchanged
ones included). Without it the freshness gate would find no completion for those
orgs and re-dispatch every one of them, and the read path would report `running`
with `lastCompletedAt: null`, which the webapp banner polls forever. This
freshness fallback has no evidence when there are no issue rows. Once an
`AgentRun` exists it wins and the rows stop mattering.

- `trendingIssues.prompt.ts` requires a `fetchPage` for every cited source,
  takes `article_date` only from the page's published date, and limits each
  detail to what the cited excerpt supports. A quiet district's reason fields
  name the source layers that were missing.
- The office-exists gate is the one rule the judge cost twice, in both
  directions. It first read a seat missing under its own word as a real office
  (filing Hartford city news under a county commission abolished in 1960), so
  the prompt sends a nonexistent office to `insufficient_signal`. `WARD 2` in
  `FAYETTEVILLE CITY WARD 2, NC` is the voter file's word for that city's
  Council District 2, so an empty list against it is a failed run; the seat
  word is the only part of the input that translates, and looking the seat up
  by it in a namesake city is how the same rule produced three Fayetteville,
  **Arkansas** issues against a `state: 'NC'` run. Reach for this rule before
  changing either half.
- `trendingIssues.schema.ts` is the agent's schema. The model does not
  write `organization_slug` or `generated_for_run_id`; `trendingIssuesArtifact`
  adds them, so `onArtifact` hands `ingestAgentArtifact` the artifact shape the
  product renders, and the same validation and upsert run.
- `ingestAgentArtifact` skips a run that already stamped issues, because
  `onArtifact` can run twice for one run.

### top_community_issues

- `topCommunityIssues.prompt.ts` requires a `fetchPage` for every cited source,
  takes `article_date` off the page, and uses the same office-exists gate as
  `trending_issues`.
- The fixed `get_district_issue_signals` read covers the run organization's
  authorized district. It returns covered aggregate topic metrics, not raw
  scores or model-written SQL. Missing scope does not fall back to the state;
  the run can report `insufficient_signal`. The shared people tools use the
  same organization policy, but neither metadata nor ordinary reads can back
  modeled claims. Topic scores are within-state percentile ranks; a threshold
  count is not a headcount of people with that view. `districtDescriptor` is
  only prose for web research, never a warehouse scope override. The gp-api
  dispatcher saves the server-resolved district and position IDs with the run.
  The worker rejects a changed district or position (even in the same
  district) before the model, at district reads, and before checkpointing the
  artifact. Applying it (including replay) rechecks both IDs with the org row
  locked in the feed write transaction. Pre-binding runs fail on a shape change
  without automatic replacement or feed writes; normal dispatch can start a
  fresh bound run. A matching scope with no covered data can still report
  `insufficient_signal`.
  The judge's dev/preview route binds a matching Serve owner target from the
  server even when the L2 hints are omitted. Only a test owner can run a
  different target; those runs have no people or feed reads and do not ingest.
- Signup's `HIGH` priority is not carried over.
- `onArtifact` is the same `ingestAgentArtifact` path: the upsert with
  archive-by-omission, carried `existing_issue_id`s (so a priority made from
  an issue stays on it), task cards on a refresh, and the Segment events below,
  including Initial Issues Generated, which drives the HubSpot "your issues are
  ready" email.

## Starter issues

The win-office sweep queues `communityIssueWelcomeResearch` for recent
ever-Pro campaigns with unfinished offices (prepared or confirmed). This
org-keyed job runs the starter search and focus rating only. It never
dispatches the full feed agents or sends their initial email. The browser
shares an active pre-visit search, but starts its own job if bulk work is
waiting for capacity or a retry. The bulk worker yields if the browser job
is pending. Both decisions use the same office row lock, not held during
paid work. `searchPending` checks the browser job and active pre-visit work
only. Pre-visit generation failures retry in pg-boss; the next daily sweep
rechecks stored data, not the old job's status.

Starter rows have `lastRefreshedRunId: null` and a minimal `detail` (sources +
overview) that passes `DetailSchema`. An issue without a URL from the Web
Answer citation data is dropped, and its detail keeps only the URLs that
issue itself cited (deduplicated), not every page the run read: those belong
to the other issues. Detail keeps those citations for the issue page and the
onboarding and dashboard cards. The full
`top_community_issues` run
reads them back through `GET_community_issues`, carries the IDs it can
verify, adds what the quick pass missed, re-ranks the whole list, and
archives the rest by omission. A starter row the official prioritized in
onboarding is kept, per the instruction's "never drop a prioritized issue".

All three citation reads (the issue list and detail, onboarding options and
welcome focus cards) use `communityIssueCitations`. Only starter rows
(`lastRefreshedRunId: null`) take URL links from `detail.sources`, because
only starter details were filtered against Web Answer citations. A rated
issue keeps its verified `focusCitationUrls` on those surfaces, including
after a full run rewrites its detail. The issue detail page still renders the
full run's own `detail.sources` as before.

So a starter row is not a generation: `wasFirstGenerationForList` and the
Initial Issues Generated check count only rows with a `lastRefreshedRunId`.
The first agent run is still the first generation, which keeps the
once-per-org email on agent output and keeps task cards off the first list.

## Onboarding gate

The `trendingIssuesDaily` (`0 8 * * *` UTC) and `topCommunityIssuesDaily`
(`0 9 * * *` UTC) pg-boss schedules (`fanOutSlice`) select only offices with
`onboardingCompletedAt`
set, so an office nobody finished setting up costs no agent runs. The
signup hook (`onElectedOfficeCreated`) also waits for it: `ElectedOfficeService`
calls it on an onboarded create or at the pledge. Every other dispatch path
(`POST /onboarding`, landing, staff and admin) ignores it.

## Activity gate

`dispatchTypeForOrg` (shared by the cron and `dispatchIfNeeded`) checks
`metaData.lastVisited` on the org's user via a `skipActivityGate` option,
defaulting to `true` so `dispatchForCohort`/`dispatchSelfServe` keep their
existing unconditional-dispatch behavior. The cron's per-org
`communityIssueDispatch` job (`dispatchScheduled`) is the only caller that passes `skipActivityGate: false` — if the user hasn't
opened the product in `INACTIVITY_THRESHOLD_DAYS` (30), it fires
`Community Issues - Top Issues Dispatch Skipped` or `Community Issues -
Trending Issues Dispatch Skipped` (per list, feeds a HubSpot
re-engagement email) instead of dispatching. `dispatchIfNeeded` passes
`skipActivityGate: true`
explicitly. The gate itself (`isInactiveUser`, `INACTIVITY_THRESHOLD_DAYS`)
lives in `src/shared/util/userActivity.util.ts`, shared with
`meetingBriefings.service.ts` — the two domains use the same threshold and
comparison, just wired through different dispatch flows.

## Where a real run works

A real run executes in gp-api's own agent worker, so it works anywhere
gp-api has a real `ANTHROPIC_API_KEY`, locally included
(`top_community_issues` also needs the `PEOPLE_DATABRICKS_*` identity for its
lean query).

- **Local:** yes, when the pg-boss worker is running and gp-api has an
  `ANTHROPIC_API_KEY`. Use `POST /seed` for UI work that does not need a real
  model run.
- **PR preview:** manual dispatch works when the preview has an
  `ANTHROPIC_API_KEY`; the automation gates are off.
- **Dev:** yes, but only when triggered by hand. `MEETINGS_AUTOMATION_ENABLED`
  is `true` only in prod, and it gates only `onElectedOfficeCreated` and the
  crons. So a new dev office dispatches nothing. Use the staff buttons on the
  Serve Community Issues page (`POST /self-dispatch`, `@goodparty.org`
  login), `POST /dispatch-if-needed`, or `POST /dispatch`.
- **Prod:** yes, on real traffic. `MEETINGS_AUTOMATION_ENABLED` is `true`
  there, so a new office and the daily crons dispatch without anyone asking.

## Test command

```bash
npx vitest run src/communityIssues/
```

## Email event props

`flattenIssuesForEmail` (in `communityIssue.service.ts`) flattens ranked issues into scalar props for HubSpot. Per issue N: `…NTitle`/`…NSummary` (full text, existing workflows depend on them), `…NShortTitle` (~60 chars) and `…NTeaser` (~120 chars), both cut on a word boundary with `…` (`communityIssueEmailText.ts`). Initial/Top/Trending events also carry `leadIssueTitle` (short) and `leadIssueTeaser` for issue #1 of the list that triggered the event (top list for Initial). Use the short fields in subject lines.
