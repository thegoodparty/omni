# src/raceOpponent/ — Know Your Opponent (backend)

Opposition research for Win candidates: collect public, **sourced** facts on the
opponents in a race, turn them into candidate-facing analysis, and pair them with
the candidate's own positions as ready-to-send **contrasts**. Pro-gated (the
`win-know-your-opponent` flag was removed after full rollout). Built across four
epics (P0 ENG-10525 → P4 ENG-10604); the tech design lives at ClickUp doc
`2ky4jq2q-91513`.

## The one thing to understand first: two engines coexist here

This module contains **two distinct pipelines** that share a controller and the
`assertAccess` gate but otherwise do not interact. Conflating them is the most
common mistake.

| | **Relaxed path** (P2/P3/P4) | **Strict engine** (P1) |
|---|---|---|
| Experiments | `race_opponent_collection` → `race_opponent_summary` → `race_opponent_actions` | `self_research` → `opponent_research` |
| What it produces | `RaceOpponent` (raw collected text) + `RaceOpponentSummary` (threat tier, why-it-matters, issue contrasts) | `RaceOpponentResearch` → sourced `RaceOpponentFinding` → `RaceOpponentContrast` |
| Sourcing bar | relaxed — structures already-collected text | **sourced-or-silent**: every finding/contrast carries a `source_url` + extract, grounded by the QA gate |
| What renders it | the live `/dashboard/race-opponent` page (list, threat tiers, issue contrasts) | `OpponentResearch` / contrasts UI (self-research front door, fair-line review) |
| Routes | `collect`, `opponents/manual`, `get`, `field` (free) | `self-research/*`, `opponents/identify·research·profile·activity`, `contrasts/*` |
| Self-research gate | **no** (manual entry is the candidate's own input) — except `collect`, which is the functional trigger and IS gated | **yes** — hard 403 until the candidate's self-research pass completes |

The page the candidate actually sees today renders the **relaxed** path. The strict
engine is the sourced contrast system; it stays the untouched "v1" engine. When you
change "opponent research", be explicit about which one.

## Key files

| File | Role |
|------|------|
| `raceOpponent.controller.ts` | All routes (`campaigns/mine/race-opponent`). HTTP only; gating + service dispatch. Heavily commented — the routes are the spec. |
| `raceOpponent.constants.ts` | Experiment-type strings, `MAX_*_ATTEMPTS` caps, `CONTRAST_ALLOWED_CATEGORIES`, `CONTRAST_INFLATION_TERMS`, `DATASET_SOURCE_SCHEMES` |
| `services/raceOpponent.service.ts` | **Relaxed path** + the module's `assertAccess` (Pro). `collect` / `collectManual` / `get`; dispatches the chain and reads the summary |
| `services/raceOpponentRun.ts` | One chain link's newest run and its in-flight check, and the status vocabulary it maps onto |
| `services/raceOpponentPersist.service.ts` | The chain's writes, called from each link's `onArtifact` |
| `services/opponentResearch.service.ts` | **Strict engine** dispatch: `identify` / `start` / `profile`; builds `candidate_platform` from `Website.content.about` (NOT CampaignStory — see ENG-10607) |
| `services/selfResearch.service.ts` | Strict engine front door: `start` / `status` / `report` of the candidate's own pass |
| `services/selfResearchGate.service.ts` | The hard 403 gate (PRD Requirement B). `assertSelfResearchComplete` |
| `services/contrastEngine.service.ts` | Pairs findings with the candidate's positions into contrasts; category allowlist enforced |
| `services/contrastTone.service.ts` | Deterministic inflation-term strip; a draft that still reads near-the-line routes to fair-line review |
| `services/contrastReviewVerdict.service.ts` | Reviewer (Campaign Success, admin-only) applies the fair-line verdict |
| `services/contrastRouting.service.ts` | Route an approved contrast into **Website issues** (legacy: Campaign Story) or a draft texting Outreach — DRAFT only, never sends |
| `services/contrastEdit.service.ts` | Candidate edits draft contrast text before routing |
| `services/raceOpponentActivity.service.ts` | "What's new" finding stream; advances `lastViewedAt` |
| `services/opponentResearchSchedule.service.ts` | `opponentResearchRefreshDaily` pg-boss schedule (Pro campaigns), one `opponentResearchRedispatch` job per row; dispatches `opponent_research` |
| `services/*Persist.service.ts` | Persist helpers exported for reuse (`RaceOpponentPersistService`, `RaceOpponentResearchPersistService`) |

## Routes + gating

Every route is owner-scoped (`@UseCampaign`) and gated by **`assertAccess`**
(Pro), except `GET field`: the free preview's list of who else filed for the
seat. It reads the race's candidacies from the election database
(`CandidaciesService.findFieldByRace`, keyed by `details.raceId`, which
holds either the race's own id or its BallotReady hash) and returns name,
party and incumbency only (`RaceFieldResponseSchema`), never contact columns,
and dispatches nothing. It leaves out the candidate's own candidacy by
`User.personId` (matched to `gpCandidateId` or `personId`), and by name while
`personId` is null. No race, or no race match, is an empty list. On top of
that:

- `collect`, `opponents/identify·research·profile·activity`,
  `contrasts/generate·route·edit` also call
  `selfResearchGate.assertSelfResearchComplete` → **403** until the self-research pass
  is `completed`. `opponents/manual` (confirmed input), `GET contrasts` (read-only
  list — `assertAccess` only), and **`self-research/*`** (the front door for the pass
  itself — gating it here would be circular) do **not**.
- `contrasts/:id/review-verdict` is **admin-only** (`@Roles(admin)`) and intentionally
  skips owner scope — it acts on one contrast across campaigns and needs a reviewer
  identity (no pure-M2M caller).

## Agents it runs

`race_opponent_collection`, `race_opponent_summary`, `race_opponent_actions`,
`self_research`, `opponent_research` — each native, defined in its own agent
directory under `src/raceOpponent/`. In-flight
dedup on the run table keyed by type+status prevents double paid runs; the
auto-dispatch trigger (Pro upgrade) and the daily cron reuse the same guard. Per-row
lifetime caps (`MAX_SELF_RESEARCH_ATTEMPTS`, `MAX_OPPONENT_RESEARCH_ATTEMPTS`) surface
`retry` instead of looping paid runs.

**The relaxed chain runs in gp-api, per link.** `dispatchChain` calls
`AgentsService.run`. Collection locks the campaign while it checks and binds
its exact run ID. The persister uses that binding to reject an older run's
results, and the terminal-run trigger clears the matching lease. Every reader goes through `services/raceOpponentRun.ts`'s
`latestChainRun` and `findInFlightChainRun`, which query `AgentRun`
(`collectionStatus`, `postCollectionStatus`, and both re-chain readers). The
strict passes dispatch the same way (see below). After the final PMF drain
check, the strict deploy backfill refreshes the compatibility snapshot of
PMF discovery and collection on `RaceOpponentRetiredOutcome` and marks queued
or running research still bound to PMF runs failed. This means
a completed empty collection stays completed even on ordinary `collect`, and a
failed or abandoned run stays retryable without an `ExperimentRun` read. A newer
native collection wins by dispatch time. For a completed retired collection,
`get` waits only for a queued or running native summary dispatched after the
collection started and no earlier than its collected rows. An empty result does
not wait on a previous cycle's summary, and a failed summary settles to the
collected rows. Before any collection, retired discovery applies only while the
plan still names that discovery: completion requires the plan's persistence
marker. A persisted empty pass is complete, but a roster still needs collection
and reports idle so the page can start it.

Manual entry can still start a collection and add names while Campaign Plan
opposition research is claimed. It does not stamp `oppositionPersistedAt` while
the plan has that claim, since the dispatcher still needs to bind its run.

The deploy backfill's `ExperimentRun` reads and the rollout SQL guards that
consult that table are final-drop dependencies. The retired outcome snapshot
is product data; the runtime reader does not depend on the retired run table.

The chain passes output stage to stage **through the database, never through the
engine**: a completed collection persists its items and rows replace the
campaign's, then `dispatchSummary` reads those rows back into the summary input; a
completed summary persists `RaceOpponentSummary` rows, then `dispatchActions`
flattens them into the actions input. Each link's `onArtifact` calls
`persistCollection` / `persistSummary` / `persistActions`. A completed actions run
persists its cards into `RaceOpponentStandoutAction` (delete+createMany in one
transaction, `order` = artifact index; per-card contract validation drops a bad
card, but a non-empty artifact whose EVERY card fails is malformed and fails the
run without touching prior rows — while a validly-empty `actions: []` clears
them and stays completed). `get()` serves the cards as `standoutActions`,
ordered by `order`, re-validated on read (a bad row is omitted, never thrown).
Replacement transactions set `app.compat_dispatch` locally so they can clean
up rows the rollout's delete guard protects from older writers.

The chain's agents live next to this module: `raceOpponentCollectionAgent/`,
`raceOpponentSummaryAgent/`, `raceOpponentActionsAgent/`. Collection and summary
are web-tools-only. Actions has no web tools. It uses
`get_district_issue_signals` for modeled topic evidence: one predetermined
aggregate over the authorized Win district, returning only covered topics and
threshold pairs that pass the cell-size floor. A threshold share is the share
of active voter records clearing a modeled cutoff, not a share who hold the
view. If either threshold is suppressed the card stays numberless. The model
cannot name the underlying columns or use its input's district fields to
widen the read.
Only the fixed aggregate counts as evidence; numberless cards
can still use the existing no-district or no-coverage carve-outs.

Each link's completion releases the next one from `onArtifact` and from
`onFailure`, and both re-chains exclude their own run id: the engine calls them
before the run is marked terminal, so the finishing row still looks in flight and
would answer its own dedup. A summary run also skips a collected source the
summary input schema cannot accept (a non-http URL, empty text) rather than
failing the whole dispatch for it; each skip is logged, because a dropped source
is evidence that did not reach the summary.

## `self_research`

`SelfResearchService` dispatches `self_research` through `AgentsService.run`.

Three pieces hold it together:

- **`selfResearchAgent/selfResearch.schema.ts` is the output contract.** The
  model never writes `generated_at`; `selfResearchArtifact` stamps it, so
  `onArtifact` hands the persist a complete artifact.
- **The run and the row bind together.** `start()` claims the row, then
  creates the `AgentRun` and writes its id onto the claim in one
  transaction, so no worker can pick the run up before the row names it.
  `ingestAgentArtifact` persists to the row bound to that exact run id, and
  adopts it when this run superseded the one it names (see below).
- **A research row is settled from the run it is bound to.** The persist marks
  it `completed` on success. Nothing flips it on an `AgentRun` failure — there is
  no completion callback — so `SelfResearchService`'s own read
  (`reconciledSelfRow`) settles it from that run. A completed pass is settled
  only off the write that persists its findings. `superseded` is not in flight:
  `supersede` starts a successor under a new id nothing links, so the predecessor
  is followed to that successor and the row rebinds to it — the successor runs
  the same input and is the run that will actually produce the artifact.
  `ingestAgentArtifact` makes the same adoption for the same reason: a
  replacement can finish before any read settles the row, and dropping its
  findings would throw away a paid run.
- **No subagent fan-out.** The original experiment had six researcher
  subagents; a run is one conversation, so the prompt works the six categories in
  sequence.

## `opponent_research`

`OpponentResearchService` dispatches through `AgentsService.run`. Profile and
start reconcile failures against the row's bound run. The activity envelope and
scheduled refresh gate read `AgentRun`, `SUPERSEDED` included. With no native
refresh, a completed product pass settles the activity feed even if it found
nothing. Migration settlement and activity view marks leave `updatedAt` alone,
since it determines which research pass is active. The daily refresh chooses
the oldest settled pass below the lifetime cap per campaign.

The job and opponent row bind in one transaction. A native shape change
rebinds that exact row in the replacement job's transaction as well: the
organization can have several opponent rows and unbound judge runs. Both
engines check the active run binding inside the findings write transaction,
after asynchronous URL validation. Late results cannot overwrite a refresh.
The hooks release the shared PDF cache on completion, terminal failure and
supersession.

`opponentResearchAgent/` uses the existing web and public PDF readers and the
shared scoped Win `describe_people_data` and `query_people_data` tools. The
tools are unavailable in synthetic organizations or without a future election
date. The prompt further limits corroboration to already-established identities
in verified races and forbids copying nonpublic tool data into the
artifact or external tool arguments. This is a prompt rule, not an egress
filter. The projection has no official registration status or date; the native
schema requires `residency_data: unavailable` and disallows dataset citations
and residency-category findings. The `AgentRun` artifact includes
`generated_at`; the schema supplies it when the model leaves it out.

Run the `opponent_research` pairwise comparison locally with a private cohort.
Do not commit the cohort or publish its case inputs and outputs to CI.

## Sourced-or-silent + fair-line (the strict engine's invariants)

- **Sourced-or-silent**: a finding/contrast with no real source is dropped, not shown.
  Grounding is the broker/QA gate's job (each `source_extract` is substring-checked
  against its cited source). `DATASET_SOURCE_SCHEMES` (e.g. `l2:`) skip the network
  reachability check — a dataset URI is not fetchable.
- **Contrast category allowlist** (`CONTRAST_ALLOWED_CATEGORIES`): only an opponent's
  PUBLIC CONDUCT can become a contrast. Family/health/private life/rumor are off-limits
  **server-side**, not as a prompt suggestion.
- **Tone/fair-line**: `CONTRAST_INFLATION_TERMS` are stripped deterministically; if a
  strip fired, the draft routes to human fair-line review (`pending_review`) rather than
  being returned. The candidate read path (`GET contrasts`) shows cleared/approved/used
  only.

## Prisma models (`prisma/schema/raceOpponent.prisma`)

`RaceOpponent` (relaxed raw text) · `RaceOpponentSummary` (relaxed analysis: threat
tier, issue contrasts) · `RaceOpponentFieldAnalysis` (campaign-level SWOT
`sections`, one row per campaign) · `RaceOpponentStandoutAction` (stand-out
action cards, `@@unique([campaignId, order])`) · `RaceOpponentResearch` (strict pass, `kind`
self|opponent) · `RaceOpponentFinding` (sourced, `source_url` required) ·
`RaceOpponentContrast` (`source_url`, status lifecycle, routing FKs).

## Gotchas

- **`buildPlatform` / `buildCandidatePlatform` read `Website.content.about`, never
  `CampaignStory`** (ENG-10524/10607 moved candidate issues to the Website store). Don't
  reintroduce a `campaignStory.issues` read.
- **`routeToStory` writes to Website issues** and sets `routedWebsiteId`. `routedStoryId`
  + `campaign_story.issues` are **legacy columns kept for rolling-deploy safety**
  (ENG-10603 was expand-only); the destructive drop is a deferred follow-up
  (ClickUp `86aj9z8g4`) that ships only after the expand reaches prod. Don't `select`
  `campaign_story.issues` as a research input.
- **The daily refresh cron dispatches `opponent_research`, not
  `race_opponent_collection`** — they are different agents and never double-fire the
  relaxed collection.
- **DI cycle**: importing `RaceOpponentService` into `CampaignsService`/`PaymentsModule`
  closes a module cycle. The Pro-upgrade auto-dispatch trigger resolves the service
  lazily via `ModuleRef.get(..., { strict: false })` (see `campaigns.service.ts` /
  `paymentEventsService.ts`).
- **`setIsPro` wraps its read+write in a `Serializable` `$transaction`** so concurrent
  at-least-once Stripe webhook retries can't both detect the `false→true` transition and
  double-dispatch the auto-collection.
