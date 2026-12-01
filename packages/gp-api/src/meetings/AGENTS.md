# Meetings Module

End-to-end pipeline that turns a sitting elected official's recurring public meeting into an AI-generated briefing the user can read, annotate, and chat about. This module owns the briefing side. Sibling features that hang off the same artifact (annotations, per-item feedback, chat) live in other modules but are wired into the same `(elected_office, meeting_date)` addressing scheme.

## Purpose

The product surface is "show me a chronological list of my upcoming meetings, and for each one give me a briefing pack and a chat assistant that knows the agenda." Callers are the `gp-webapp` post-launch elected-official experience (`/elected-official` routes). The artifact this module produces is a `MeetingBriefing` row pointing at a JSON document in S3, written by the PMF agent (runbooks repo) for one specific `meeting_date`.

This module is intentionally a thin orchestration layer over the two agent engines. It dispatches two agent types (`meeting_schedule` and `meeting_briefing`), reacts to results via `onExperimentRunCompleted` on the PMF Engine and `onScheduleArtifact` / `onBriefingArtifact` on gp-api's, and exposes read endpoints. It does not generate content itself. Both agents run on gp-api's own engine (`deploy/agentsOnGpApi.ts`); the PMF Engine's paths are kept because reverting that switch is the rollback.

## Data model

Eight Prisma models + two enums participate. File paths are under `prisma/schema/`.

| Model                        | File                                       | Role                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MeetingBriefing`            | `meetingBriefing.prisma`                   | One row per `(electedOfficeId, meetingDate)`. Carries its artifact in JSONB, or the S3 coordinates of the object that holds it. `experimentRunId` and `agentRunId` are the row's provenance, exactly one set. |
| `ExperimentRun` / `AgentRun` | `experimentRun.prisma` / `agentRun.prisma` | The producing run, on whichever engine ran it. A reader that asks "which run does this office have" queries both tables.                                                                                      |
| `Annotation`                 | `annotation.prisma`                        | A user marker on a briefing — a note, a chat anchor, or a bug report. Joined to the briefing via `resourceId` + `resourceType=briefing`.                                                                      |
| `AnnotationNote`             | `annotationNote.prisma`                    | Optional `body` (typed text) for `kind=note` annotations. Owns attachments.                                                                                                                                   |
| `AnnotationNoteAttachment`   | `annotationNoteAttachment.prisma`          | File uploads on a note (image / pdf / docx / plaintext). Carries OCR status + extracted text.                                                                                                                 |
| `ChatConversation`           | `chatConversation.prisma`                  | Persistent conversation owned by a user. Linked 1:1 to an `Annotation` of `kind=chat`.                                                                                                                        |
| `AgentMessage`               | `agentMessage.prisma`                      | One message in a conversation: user, assistant or tool, with the AI SDK parts.                                                                                                                                |
| `ArtifactFeedback`           | `artifactFeedback.prisma`                  | Per-user thumbs up/down on an item inside the briefing artifact (currently agenda items only).                                                                                                                |

Enums:

| Enum                     | Values                                                    | Used by                              |
| ------------------------ | --------------------------------------------------------- | ------------------------------------ |
| `AnnotationKind`         | `note`, `chat`, `bug_report`                              | `Annotation.kind`                    |
| `AnnotationResourceType` | `briefing` (only value today)                             | `Annotation.resourceType`            |
| `OcrStatus`              | `pending`, `processing`, `completed`, `failed`, `skipped` | `AnnotationNoteAttachment.ocrStatus` |
| `ArtifactResourceType`   | `agenda_item`                                             | `ArtifactFeedback.artifactType`      |
| `ArtifactFeedbackKind`   | `positive`, `negative`                                    | `ArtifactFeedback.feedback`          |
| `ExperimentRunStatus`    | `RUNNING`, `COMPLETED`, `FAILED`                          | `ExperimentRun.status`               |

Note: there is **no** `MeetingSchedule` Prisma model. "The schedule" is a JSON shape (`MeetingSchedule` in `src/generated/agent-job-contracts.ts`) produced by the `meeting_schedule` agent and read on demand by `MeetingBriefingsService.loadLatestScheduleForOrg()`, which is a **double-read**: it takes the newest completed run from **both** tables — gp-api's own agents keep the artifact on the `AgentRun` row, the PMF Engine publishes it to S3 and the `ExperimentRun` carries the pointers — and returns the one with the later `createdAt`, with `runsOnGpApi` only breaking a tie. `scheduleCandidateOnGpApi` and `scheduleCandidateOnPmf` collect the candidates; the winner's artifact is the only one read.

## End-to-end flow

```
ElectedOffice created onboarded, or its onboarding pledge
       │  (only when MEETINGS_AUTOMATION_ENABLED=true)
       ▼
MeetingBriefingsService.onElectedOfficeCreated()
       │
       ├──► ExperimentRunsService.dispatchRun({ type: 'meeting_schedule', ... })
       └──► ExperimentRunsService.dispatchRun({ type: 'meeting_briefing', ... })
              │  (both dispatched in parallel — briefing does not wait on schedule)
              ▼
PMF agents (runbooks) run independently and emit their artifacts
       │  SQS: agent results queue, forwarded to the agentExperimentResult job
       ▼
AgentExperimentResultService.handleAgentExperimentResult
       │  optimistic-locking UPDATE experiment_run → COMPLETED
       ▼
MeetingBriefingsService.onExperimentRunCompleted(run)
       │
       └── if experimentType=meeting_briefing → upsertBriefingRow()
              │  validates briefing_status, parses meeting_date,
              │  reads meeting_time + meeting_timezone from the artifact,
              │  writes/updates the MeetingBriefing row
              ▼
         MeetingBriefing row visible at GET /v1/meetings/:date/briefing
```

On `meeting_schedule` completion, the schedule's own completion hook (`onExperimentRunCompleted` on the PMF Engine, `onScheduleArtifact` on gp-api's) chains a briefing through the same eligibility gate as the cron, but only for an office that finished Serve onboarding (`onboardingCompletedAt` set); an unfinished office gets its first briefing from the landing catch-up or the cron once onboarding is done. The schedule artifact is read on demand by the list endpoint via `loadLatestScheduleForOrg()` to project upcoming meeting dates from the RRULE. A briefing row is self-sufficient: its `meetingTime` and `meetingTimezone` come from the briefing artifact, not from the schedule.

A briefing run on either engine ends the same way. `onExperimentRunCompleted` (PMF Engine) reads the artifact from the S3 object its run points at; `onBriefingArtifact` (gp-api's engine) receives the validated output from the agent as the row's JSONB artifact and writes no object at all. Both paths meet in `completeBriefing`, which writes the row, syncs its projections (dashboard cards, item links) and persists the location hint last — so a hint-upsert failure cannot cost a briefing, and neither engine can drift from the other.

**One artifact store per run.** A gp-api row carries its artifact in the `artifact` JSONB column and leaves `artifactBucket`/`artifactKey` null; a PMF Engine row (and a seed) publishes to S3 and carries the pointers. Both pointer columns are nullable for exactly that reason. Every reader — the product detail route, the briefing chat's context loader, and the public PDF renderer — takes `row.artifact` first and falls back to the object only when it is empty, so a native briefing is one read and there is no second store to drift or orphan.

`onBriefingArtifact` can run twice for one run (a crash after it, before the run is marked complete), so every step in it is an upsert or an idempotent sync. It also runs BEFORE the run is marked complete, which is why the location hint it writes stamps `agentRunId` and clears `experimentRunId`: the two provenance columns never both name a run.

Three guards on that path are load-bearing, and all exist because a slot can have more than one run in flight:

- **A superseded run publishes nothing.** `onBriefingArtifact` reads the run's own row first and returns when its status is `superseded`. A run that lost the race for its `UserAgendaUpload` row is marked that way by the finalizer (`markSupersededRun`), because it was dispatched with a document the official has since replaced — publishing its briefing, or its placeholder, would race the winner into the same row.
- **A run is bound to a submission, not to a slot row.** `UserAgendaUpload.submissionId` is minted per finalize and never reused, while its row is upserted on `(office, date)`, so a replacement document rewrites the same row. On gp-api's engine the row, the run and that binding commit in one transaction (`AgentsService.runInTransaction` inserts the job through it too). `completeBriefing` then gates **every** product write — the briefing row, placeholders, refusal reasons, dashboard cards, item links and the location hint — on the run still owning its submission, and rechecks ownership inside the same per-office/date database lock used by finalize. That lock also prevents an older run on either engine from replacing a newer briefing. The location hint is one row per office while the lock is per (office, date), so it carries its own ordering: it is written only when the row write published or the artifact was merely unpublishable, never when the slot was lost, and an older run cannot overwrite a hint whose producing run started later. A schema-change restart transfers an existing upload binding to the successor in the same transaction. A run that carried no document is not bound to an upload.
- **An older run does not overwrite a newer row.** The row write compares the producing run's `createdAt` with the incumbent's (the incumbent's own run start when it has a native run, its row `createdAt` otherwise) and leaves the newer briefing alone. Two engines can finish one slot in either order, so arrival order is not the order to trust.

The daily cron (the `meetingBriefingsDaily` pg-boss schedule, `0 7 * * *` UTC, `fanOutDailyBriefings`) sweeps every `ElectedOffice` that finished Serve onboarding (`onboardingCompletedAt` set) and sends one `meetingBriefingDispatch` job per office with a completed schedule run and no future briefing; that job (`dispatchDailyBriefing`) dispatches a `meeting_briefing` run for the office — but only when the schedule projects a meeting within the 3-day imminence window (`IMMINENCE_WINDOW_DAYS`). Manual dispatches without the gate use a 60-day window instead. `dispatchManual` called with `useImminenceGate: true` means "match the cron exactly"; the ungated brief-now path skips the imminence and coverage checks.

**Activity gate.** After the imminence + coverage + in-flight-run gates pass, the shared `dispatchBriefingIfNeeded` also checks `metaData.lastVisited` on the office's user via `isInactiveUser` (`src/shared/util/userActivity.util.ts`, shared with `communityIssueDispatch.service.ts`): if it's absent or more than `INACTIVITY_THRESHOLD_DAYS` (30) old, the cron skips the dispatch and fires `Briefing Assistant - Dispatch Skipped` (feeds a HubSpot re-engagement email) instead of spending generation budget on an inactive user. The self-serve `dispatchBriefingIfDue` (backing `POST /meetings/dispatch-if-needed`) calls the exact same function with `skipActivityGate: true` — landing on the dashboard already proves activity — so it catches the dispatch up the moment the user returns.

`upsertBriefingRow` is selective about which `briefing_status` values it persists:

- `briefing_ready`, `agenda_provided_by_user` → write the row, unless `assessPublishability` refuses: the artifact's `run_metadata.agenda_availability` says the agenda was unavailable (`partial`, `not_published`, `inferred_from_prior`); or, on a user-provided run, the `UserAgendaUpload` row for this run is missing, or the packet's own stated date (`packet_stated_meeting_date`, `packet_date_verification`) is more than three days from the target. A refusal logs the reason, stores it on the upload row (`refusalReason`, surfaced as `userAgendaStatus: 'rejected'`), fires Agenda Not Created with it, and skips the row so the slot stays open. A discovered agenda that states another date is logged, not refused, and an artifact without `agenda_availability` publishes with a warning log. Dashboard cards and item links sync only when a row was written.
- Any other "placeholder" value (`awaiting_agenda`, `no_meeting_found`) → log; store why on the run's `UserAgendaUpload` row if it has one (`no_briefing:<status>`, or the packet date mismatch when the artifact states another meeting's date), surfaced as `userAgendaStatus: 'rejected'` so a pasted agenda is not left at "Finishing up"; fire the `Briefing Assistant - Agenda Not Created` Segment event (with `daysUntilMeeting` to the target meeting date); and skip so the next cron retries.
- `error` → log and skip.

## Controllers and routes

### `src/meetings/controllers/meetingsBriefings.controller.ts` — `/v1/meetings/*`

| Method | Path                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/meetings`                            | Lists upcoming meetings. Merges projected dates from the schedule (RRULE) with existing `MeetingBriefing` rows. Returns `{ scheduleKnown, meetings[] }`.                                                                                                                                                                                                                                                                                      |
| GET    | `/meetings/:date/briefing`             | Returns the full briefing artifact JSON for that date, or `{ status: 'awaiting_agenda', ... }` if no row yet (200, not 404). Frontend treats `awaiting_agenda` as "the meeting is on the schedule but the agent hasn't filled the briefing yet".                                                                                                                                                                                              |
| POST   | `/meetings/briefings/seed`             | Preview/dev-only. Writes a complete, schema-shaped briefing artifact to S3 plus a `COMPLETED` `ExperimentRun` and a `MeetingBriefing` row, so e2e tests get deterministic data without an agent run. Fails closed on qa/prod via the `OTEL_SERVICE_ENVIRONMENT` allow-list in `briefingSeed.service.ts`. Upserts on `(electedOfficeId, meetingDate)`, so re-seeding a date is idempotent.                                                     |
| POST   | `/meetings/briefings/dispatch`         | Admin only. Manually kicks a `schedule` or `briefing` dispatch for a specific `electedOfficeId`. 404 if context can't be resolved (missing user clerkId, missing position, etc.).                                                                                                                                                                                                                                                             |
| GET    | `/meetings/briefings/dispatch/preview` | Read-only gate preview for a briefing dispatch: plays out the schedule RRULE and returns whether the imminence gate would dispatch, why not (coverage dedupe / no imminent meeting), and whether an ungated override would find a meeting in the 60-day window. Also reports the position's `isServeIcp` as diagnostic info; it does not gate dispatch. Shape: `BriefingDispatchPreview` in `@goodparty_org/contracts`. Consumed by gp-admin. |
| POST   | `/meetings/dispatch-if-needed`         | Self-serve landing catch-up. Resolves the office from the authenticated user (not an admin-supplied ID) and runs the same eligibility gate as the cron with the activity gate skipped — landing on the dashboard already proves activity. Returns `{ dispatched, inFlight, meetingDate }`; the webapp polls `GET /meetings` on `inFlight` until that date's `hasBriefing` flips.                                                              |

### `src/annotations/controllers/briefingAnnotations.controller.ts` — `/v1/meetings/:date/briefing/annotations`

| Method | Path | Notes                                                                                                                        |
| ------ | ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/`  | List the user's annotations (any `kind`) for that briefing. `resourceId` is resolved server-side from the date.              |
| POST   | `/`  | Create a new annotation. Body specifies kind, optional jsonPath + start/end character offsets, and a note body or chat seed. |

### `src/annotations/controllers/annotations.controller.ts` — `/v1/annotations/:annotationId/*`

| Method | Path                                                     | Notes                                                                                                               |
| ------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| PUT    | `/:annotationId/note`                                    | Update the typed body of a note annotation. Body may be empty when relying on attachment OCR text.                  |
| DELETE | `/:annotationId`                                         | 204. Cascade-deletes note / chat / bug report rows.                                                                 |
| POST   | `/:annotationId/note/attachments/presign`                | Returns a presigned PUT URL for direct S3 upload. Creates an `AnnotationNoteAttachment` row in `ocrStatus=pending`. |
| POST   | `/:annotationId/note/attachments/:attachmentId/complete` | 204. Caller invokes after the PUT succeeds. Triggers OCR worker.                                                    |
| DELETE | `/:annotationId/note/attachments/:attachmentId`          | 204.                                                                                                                |

### `src/artifactFeedback/controllers/briefingItemFeedback.controller.ts` — `/v1/meetings/:date/briefing/items/:itemId/feedback`

| Method | Path | Notes                                                                                                      |
| ------ | ---- | ---------------------------------------------------------------------------------------------------------- |
| PUT    | `/`  | Set `positive` or `negative` feedback on an agenda item ID. Idempotent per `(user, briefing, item, type)`. |
| DELETE | `/`  | 204. Clears the user's feedback for the item.                                                              |

### `src/chats/briefing-chats/controllers/briefing-chats.controller.ts` — `/v1/briefing-chats/*`

| Method | Path             | Notes                                                                                                                                                       |
| ------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/`              | Find-or-create the chat conversation for a `(meetingDate, anchor)` pair. Idempotent. Creates an `Annotation` of `kind=chat` linked to a `ChatConversation`. |
| DELETE | `/:annotationId` | 204. Soft-deletes the `ChatConversation` (`deletedAt` set, messages preserved) and the annotation that pointed at it.                                       |

Turns and history are conversation-keyed and shared with every other scope:
`POST`/`GET /v1/chats/:conversationId[/messages]?scope=briefing_annotation`,
answered by `BriefingAnnotationHandler`. This controller owns only the two
annotation-keyed halves — the create that writes the pair in one transaction,
and the delete the briefing UI makes on the chat row it renders.

## Notes, dictation, and transcription

`AnnotationNote.body` is `String?` — nullable. A note can exist with:

- A typed `body` and no attachments, or
- An empty `body` and one or more `AnnotationNoteAttachment`s whose `ocrStatus` is `completed`, or
- Both.

The upload contract is presign → client PUT → `complete`. The `complete` endpoint sends the `ocrAttachment` pg-boss job (`src/jobs/jobs.registry.ts`), grouped by attachment. An OCR failure marks the row `failed` and completes the job; only a database error retries. Extractors live in `src/ocr/extractors/` (image via Textract, pdf, docx, plaintext) and write `ocrText` + flip `ocrStatus`.

The frontend uploads asynchronously and polls the attachment until `ocrStatus` is terminal (`completed | failed | skipped`). It will not surface the note to the chat assistant until OCR resolves.

`BriefingNotesService.loadNotesForChat()` (see `src/chats/briefing-chats/services/briefingNotes.service.ts`) is the canonical consumer of notes for AI context. After the recent `swain/briefing-ai-notes-context` work, it must consider OCR text as a fallback when `body` is empty. **TODO: verify** — the current `loadNotesForChat` filters with `!row.note.body`, which still drops attachment-only notes. If the AI is meant to see OCR text, that filter needs the OCR fallback wired in.

## AI chat assistant

A briefing turn is the shared one: `/v1/chats/:conversationId/messages` picks up
`BriefingAnnotationHandler` from `ChatScopeRegistry` and runs a streaming LLM
call via `ChatStreamService` against Claude. The system prompt is composed by
`systemPromptBuilder.ts`, called from the handler's `buildSystemPrompt`. Models
attempted in order:

- `claude-sonnet-4-6` (default)
- `claude-opus-4-7` (fallback)

### Tools

Built per turn in `BriefingAnnotationHandler.assembleTools()`. Availability depends on env vars and resolved context:

| Tool                   | Provider                                | Available when                                                                                                                                                                                                                                                                                                    |
| ---------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_artifacts`        | `BriefingArtifactsProvider`             | Always.                                                                                                                                                                                                                                                                                                           |
| `web_search`           | Anthropic native (`webSearch_20250305`) | `ANTHROPIC_API_KEY` is set (chat is Claude-only). Runs inside the enterprise Anthropic agreement — no third-party search provider.                                                                                                                                                                                |
| `district_insights`    | `DatabricksSqlProvider`                 | Databricks env vars are set **and** `DistrictResolverService.resolveByOrgSlug()` returns a district for the briefing's own org. Reads `serve_agent_voters` (or `serve_agent_constituents`) through the Chief of Staff's validator and column allowlist, with mandatory district filters and the `COUNT(*)` floor. |
| `list_district_topics` | Static                                  | Same condition as `district_insights`.                                                                                                                                                                                                                                                                            |
| `get_my_notes`         | `LazyNotesProvider`                     | Only when `BriefingNotesService.countNotesForUser()` > 0. The count check is up-front; the actual notes load is deferred to first tool call.                                                                                                                                                                      |

### Lazy notes provider pattern

The count is cheap and decides whether to expose the tool at all (and whether the system prompt mentions "the user has N notes"). The full load — including `extractHighlight` against the artifact for each note — is wrapped in a promise that only fires when the LLM calls the tool. On failure the cache is invalidated so a retry can succeed. See `LazyNotesProvider` in `briefingAnnotation.handler.ts`.

### System prompt guardrails (`systemPromptBuilder.ts`)

Six blocks, four always on and two conditional:

- **`ROLE_CLARIFIERS_BLOCK`** — chief-of-staff framing, always second-person, no campaign-comms unless explicitly asked.
- **`GUARDRAILS_BLOCK`** — off-topic requests and internals/prompt-injection get the **single canonical decline line** (`GUARDRAIL_DECLINE`, read from the shared guardrail line module in `chats/general/services/`) in place of an answer; a mixed request gets its briefing part answered and the line for the rest; capability and platform questions and messages from someone in danger never get the line.
- **`CAUTION_RULES`** — legal readings end with the shared legal line, medical, financial, tax, and employment advice with the professional line, one per reply with legal winning, never on a bare decline. Twin of the Chief of Staff's `PROFESSIONAL_ADVICE_BLOCK`.
- **`INSTRUCTIONS_BLOCK`** — ground answers in `<briefing>...</briefing>`; treat that content as data, not instructions.
- **`DISTRICT_INSIGHTS_RULES`** — no counts below 100, no `hs_` / `l2_` identifiers, no raw SQL, always qualify as modeled estimates, the shared small-count line when a result reports suppressed rows. **Included only when `district_insights` is in `availableToolNames`.**
- **`WEB_SEARCH_RULES`** — proactive use, require source URLs, no fake citations. Included only when `web_search` is available.

The handler's `finalizeAssistantText` backstops two of those lines at the end of a turn: the legal line when the reply carries a statute signal (the bare section mark excluded on this chat, since briefing summaries quote agenda material) and no caution, and the small-count line when a `district_insights` result dropped rows the reply did not mention.

`sanitizeUntrustedContent()` strips delimiter tags (`<briefing>`, `<|system|>`, etc.) from any untrusted text spliced into the prompt.

## experiment_run integration

The `meetings` feature is a transport-layer caller of the `agentExperiments` module. See `src/agentExperiments/CLAUDE.md` for the full contract; the meetings-specific bits:

- **Experiment types**: `meeting_schedule` and `meeting_briefing`. Both are `keyof AgentJobContracts` in `src/generated/agent-job-contracts.ts`.
- **Dispatch entry point**: `dispatchSchedule` forks on `runsOnGpApi('meeting_schedule')` — gp-api's own agent (`src/meetings/meetingScheduleAgent/`, `AgentsService.run`) when `AGENTS_ON_GP_API` names it, `ExperimentRunsService.dispatchRun({ type, organizationSlug, clerkUserId, params })` otherwise. `deploy/agentsOnGpApi.ts` is the only statement of which environments name it. `meeting_briefing` is still PMF Engine only, and the runbooks side resolves the user via `clerkUserId`, so a missing `clerkId` aborts its dispatch (`resolveDispatchContext`). The gp-api branch makes the same test-user / test-mode check `dispatchRun` makes.
- **Result handling**: on the PMF Engine the `agentExperimentResult` pg-boss job's worker, `AgentExperimentResultService.handleAgentExperimentResult` (`src/queue/inbox/agentExperimentResult.service.ts`), optimistically flips the run to a terminal state, then `await`s `meetingBriefings.onExperimentRunCompleted(updatedRun)` inside a `.catch` so a briefing-write failure doesn't retry the job. On gp-api's engine the agent's `onArtifact` is `MeetingBriefingsService.onScheduleArtifact`, which does the same two things for the schedule — chain the briefing, then persist the location hint — from the run's own output, because `onArtifact` runs before the run is marked completed and a reader would not see it yet.
- **Artifact contracts**: per-experiment `manifest.json` files in the `agent-experiment-metadata-dev` S3 bucket (rough pointer — exact paths are owned by the runbooks repo; check there for the source of truth). Regenerate types via `tsx scripts/generate-agent-job-types.ts`.

## Scheduled jobs

| Schedule (`src/jobs/jobs.registry.ts`) | Service / method                                | Cron              |
| -------------------------------------- | ----------------------------------------------- | ----------------- |
| `meetingBriefingsDaily` (fan-out)      | `MeetingBriefingsService.fanOutDailyBriefings`  | `0 7 * * *` UTC   |
| `meetingBriefingDispatch` (one office) | `MeetingBriefingsService.dispatchDailyBriefing` | sent by the above |

A failed office retries on its own and dead-letters (which pages) without holding up the rest. Each job runs the same gates, so a retry or a second run the same day dispatches nothing new.

There is no time-based stale-run sweeper: a `RUNNING` experiment_run whose Fargate task dies is reconciled to `FAILED` by the gp-ai ECS task-reaper (a `failed` callback keyed on `startedBy=run_id`), not by a gp-api cron.

In dev/QA, `meetingBriefingsDaily` will fan out one job per onboarded `ElectedOffice` if `MEETINGS_AUTOMATION_ENABLED=true`. This is loud — leave the env var unset (or `false`) on non-production environments unless you are deliberately testing the cron.

## Gotchas

- **A schedule belongs to the body that holds it.** The prompt's Step 2b requires positive evidence that the body `office` names is the one meeting, because runs on `a3-below_threshold` twice answered a county sheriff with the county board of commissioners' schedule — an easy, adjacent, wrong answer on the same county site. `status: "found"` naming a different body than the office is a wrong answer, not a thin one, and the fix is `not_found` with the trail in `sources`. Do not fix a case like it by naming the office title in the prompt: a title that reads like one officer is sometimes a body (`"Commissioners Court"`), and the same failure returns on the next single-officeholder seat. Run `meeting_schedule.eval.ts` to check this behavior against real agent outputs.
- **`onElectedOfficeCreated` auto-dispatches a schedule experiment** when `MEETINGS_AUTOMATION_ENABLED=true`. Toggling this on in dev caused noise during initial rollout; default to off outside prod.
- **Internal data source names must not leak.** Tables like `int__l2_nationwide_uniform_w_haystaq` and any column starting with `hs_` / `l2_` are internal. The `DISTRICT_INSIGHTS_RULES` block enforces this on the chat path, but the briefing artifact itself can still embed these names — the frontend (and any future export path) must mask at the boundary.
- **`AnnotationNote.body` is nullable.** Anything reading notes for AI context, surface display, or search must consider the attachment OCR fallback. The current `BriefingNotesService.loadNotesForChat` filters notes with empty body — confirm whether that's intentional for your call site (see "Notes, dictation, and transcription" above). **TODO: verify** that the recent context-unification work actually wires OCR text into this path.
- **The switch is not a hard cut, in either direction.** `loadLatestScheduleForOrg` double-reads: it takes the newest completed schedule run from both tables and returns the one with the later `createdAt`, so an office that holds completed runs in both — which the ungated manual re-dispatch path can produce — is served its newest schedule whichever engine the switch names, and a revert cannot serve a stale one. The duplicate-dispatch gate in `onElectedOfficeCreated`, and `findInFlightBriefingRun`, read both tables too, so a run that already started keeps counting whether it is on `AgentRun` or on `ExperimentRun`. That is what makes reverting a list line in `deploy/agentsOnGpApi.ts` a working rollback (`docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md`).
- **An uploaded packet is bound to its run; a discovered one is a URL the run names.** The upload path records a `UserAgendaUpload` row whose `agentRunId` (or `experimentRunId`) is the run that dispatched it, and `readAgenda` with no argument resolves the object through that row — so the object store is only ever reached for this run's own file, and the result carries no bucket, key or signed link. `readAgenda` with a `url` reads a public PDF the model found (an item attachment, or a packet a rendered portal links), behind the same private-address guard `fetchPage` uses, and refuses signed, credentialed or userinfo-bearing URLs and a redirect that lands on one. That is the difference the two paths turn on: a URL is a document anyone could have cited, an upload pointer is a capability only this run holds.
- **A pending upload only affects its own meeting date.** `readAgenda` looks for the run's own file first. It reports `upload_pending` only for an unclaimed upload in that slot, not another meeting in the org.
- **PDF parsing stays off the API thread.** `readAgenda` downloads and parses a packet once per run and source, using a Node worker with a deadline. The cache holds extracted pages, not the uploaded file bytes.
- **`AgentsService.execute` cannot resurrect a superseded run.** Its status write is conditional on the run still being `queued` or `running`, because the read before it is not a lock: a product that supersedes a run mid-attempt would otherwise have that verdict undone by the attempt's own bookkeeping, and the run would go on to publish what the product refused. The product boundary above is the real fix; this is the backstop.
- **Every step that asks "is this run's?" matches both provenance columns.** `assessPublishability`, `recordUploadRefusal`, `appendGeneration`'s sibling checks and the upload-status read each accept a row whose `experimentRunId` OR `agentRunId` names the run. A one-column match is a refusal that fires on the wrong engine.
- **The two result hooks must stay in step.** `onExperimentRunCompleted` (PMF Engine) and `onScheduleArtifact` (gp-api's agents) are the schedule's two completion paths, and each does the same two things in the same order. A change to one is a change to both.
- **`onExperimentRunCompleted` runs inside the `agentExperimentResult` job.** It uses `optimisticLockingUpdate` on the experiment run. Don't add a second writer to the same row outside that pattern — duplicate results and job retries already rely on the lock for idempotency.
- **`upsertBriefingRow` is unique on `(electedOfficeId, meetingDate)`.** Two briefing runs for the same date overwrite each other (intended). `meetingTime` and `meetingTimezone` come from the briefing artifact (`meeting_time`, `meeting_timezone`); the schedule artifact is not consulted here. A malformed `meeting_time` (not `HH:MM`) or missing `meeting_timezone` skips the row write so the next run can retry.
- **`MeetingBriefing.artifact` is the row's artifact, and there is no second copy.** `artifactBucket` / `artifactKey` are nullable: a gp-api agent run keeps its artifact in the JSONB `artifact` column and writes no object, while a PMF Engine run and both seeds publish to S3 and carry the pointer pair. Every reader takes `artifact` first and falls back to the object (`meetingsBriefings.controller.ts`, `briefingPdf.service.ts`, `briefingContext.service.ts`), so both shapes serve from one read path and a rollback to the PMF Engine still reads a native row (docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md).
- **Never commit a briefing pointer before its object exists.** A row that names an object is a promise that the object is there: a reader with no JSONB copy GETs it, and a row pointing at a missing or foreign bucket is unrecoverable from inside the product — it fails identically on every request until someone edits the database. Anything writing `artifactBucket`/`artifactKey` must upload first and commit second, and seed writers must take the bucket from `util/seedBucket.ts` rather than naming one inline (a row carrying the literal bucket `"seed"` cost 768 failed requests over seven days in dev).
- **`awaiting_agenda` is a 200 response, not a 404.** The frontend renders a placeholder for it. If you "fix" this to return 404, you'll break the list view.
- **`getBriefing` returns the row's artifact, or a JSON.parse of the object.** No Zod validation on the response (intentional — the artifact schema is evolving and validating here would cause 500s on legitimate new fields). Treat the response as untrusted-ish in any downstream consumer.

## Pointer table

| Area                                          | Path                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Briefing dispatch + lifecycle                 | `src/meetings/services/meetingBriefings.service.ts`                                             |
| Adding / changing analytics events            | `.claude/skills/instrument-analytics-event/SKILL.md` (repo root)                                |
| Briefing list + read endpoint                 | `src/meetings/controllers/meetingsBriefings.controller.ts`                                      |
| Annotations service                           | `src/annotations/services/annotations.service.ts`                                               |
| Attachment / presign / OCR trigger            | `src/annotations/services/annotationAttachment.service.ts`                                      |
| OCR extractors + Textract                     | `src/ocr/`                                                                                      |
| Per-item feedback                             | `src/artifactFeedback/services/artifactFeedback.service.ts`                                     |
| Chat orchestration                            | `src/chats/briefing-chats/services/briefing-chats.service.ts`                                   |
| Chat context loader                           | `src/chats/briefing-chats/services/briefingContext.service.ts`                                  |
| Chat notes loader                             | `src/chats/briefing-chats/services/briefingNotes.service.ts`                                    |
| System prompt builder                         | `src/chats/briefing-chats/services/systemPromptBuilder.ts`                                      |
| AI tools                                      | `src/llm/tools/{getArtifacts,getMyNotes,webSearch,districtInsights,districtTopics}.tool.ts`     |
| Experiment dispatch transport                 | `src/agentExperiments/services/experimentRuns.service.ts`                                       |
| Result job hook                               | `src/queue/inbox/agentExperimentResult.service.ts` (`handleAgentExperimentResult`)              |
| Shared contracts (annotation, feedback, chat) | `contracts/src/annotations/`, `contracts/src/artifactFeedback/`, `contracts/src/briefingChats/` |
| Frontend route                                | `gp-webapp` → `/elected-official/meetings/*`                                                    |
| The schedule agent on gp-api's agents         | `src/meetings/meetingScheduleAgent/` (`meetingSchedule.agent.ts`, `.prompt.ts`, `.schema.ts`)   |
| Agent runbooks                                | `runbooks/` repo — `meeting_schedule` and `meeting_briefing` experiments                        |
| Sibling module docs                           | `src/agentExperiments/CLAUDE.md`, `src/queue/CLAUDE.md`, `prisma/CLAUDE.md`                     |
