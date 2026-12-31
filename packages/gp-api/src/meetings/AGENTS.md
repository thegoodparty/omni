# Meetings Module

End-to-end pipeline that turns a sitting elected official's recurring public meeting into an AI-generated briefing the user can read, annotate, and chat about. This module owns the briefing side. Sibling features that hang off the same artifact (annotations, per-item feedback, chat) live in other modules but are wired into the same `(elected_office, meeting_date)` addressing scheme.

## Purpose

The product surface is "show me a chronological list of my upcoming meetings, and for each one give me a briefing pack and a chat assistant that knows the agenda." Callers are the `gp-webapp` post-launch elected-official experience (`/elected-official` routes). The artifact this module produces is a `MeetingBriefing` row carrying the briefing JSON for one specific `meeting_date`.

This module is intentionally a thin orchestration layer over gp-api's agents. It dispatches two agent types (`meeting_schedule` and `meeting_briefing`), reacts to their artifacts through each agent's `onArtifact` (`onScheduleArtifact`, `onBriefingArtifact`), and exposes read endpoints. It does not generate content itself.

## Data model

Ten Prisma models + two enums participate. File paths are under `prisma/schema/`.

| Model                      | File                              | Role                                                                                                                                                                                  |
| -------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MeetingBriefing`          | `meetingBriefing.prisma`          | One row per `(electedOfficeId, meetingDate)`. Product reads use its JSONB `artifact`. Existing S3 pointers remain as provenance. |
| `MeetingSchedule`          | `meetingSchedule.prisma`          | One row per office: the validated `meeting_schedule` artifact, which is what every reader serves. `sourceRunId`/`sourceRunCreatedAt` name the run that wrote it, with no foreign key. |
| `StatedFirstMeeting`       | `statedFirstMeeting.prisma`       | One per office: the day and time of the first meeting the official gave when the schedule's was wrong.                                                                                |
| `UserAgendaUploadLegacyBriefingRun` | `userAgendaUploadLegacyBriefingRun.prisma` | Preserved failure evidence for the upload's historical run ID. |
| `Annotation`               | `annotation.prisma`               | A user marker on a briefing — a note, a chat anchor, or a bug report. Joined to the briefing via `resourceId` + `resourceType=briefing`.                                              |
| `AnnotationNote`           | `annotationNote.prisma`           | Optional `body` (typed text) for `kind=note` annotations. Owns attachments.                                                                                                           |
| `AnnotationNoteAttachment` | `annotationNoteAttachment.prisma` | File uploads on a note (image / pdf / docx / plaintext). Carries OCR status + extracted text.                                                                                         |
| `ChatConversation`         | `chatConversation.prisma`         | Persistent conversation owned by a user. Linked 1:1 to an `Annotation` of `kind=chat`.                                                                                                |
| `AgentMessage`             | `agentMessage.prisma`             | One message in a conversation: user, assistant or tool, with the AI SDK parts.                                                                                                        |
| `ArtifactFeedback`         | `artifactFeedback.prisma`         | Per-user thumbs up/down on an item inside the briefing artifact (currently agenda items only).                                                                                        |

Enums:

| Enum                     | Values                                                    | Used by                              |
| ------------------------ | --------------------------------------------------------- | ------------------------------------ |
| `AnnotationKind`         | `note`, `chat`, `bug_report`                              | `Annotation.kind`                    |
| `AnnotationResourceType` | `briefing` (only value today)                             | `Annotation.resourceType`            |
| `OcrStatus`              | `pending`, `processing`, `completed`, `failed`, `skipped` | `AnnotationNoteAttachment.ocrStatus` |
| `ArtifactResourceType`   | `agenda_item`                                             | `ArtifactFeedback.artifactType`      |
| `ArtifactFeedbackKind`   | `positive`, `negative`                                    | `ArtifactFeedback.feedback`          |

**The schedule is product content.** `MeetingSchedule` holds the validated `meeting_schedule` artifact itself, one row per office, and it is the source of truth: the list endpoint's RRULE projection, the imminence gate, briefing dispatch and the daily cron's eligibility all read that row. A completed schedule run ingests into the row through `upsertMeetingSchedule`, an atomic upsert that only replaces an older schedule or retries the same run, so a run that finishes late — or alongside another one — cannot replace the schedule an office is reading; it returns whether this run's schedule is the row's, and a run that lost chains no briefing and moves no location hint. `sourceRunId` is a bare string: it records provenance for support, and nothing may depend on the run existing. The product reads only that row, not the archive.
The product reader accepts a stored `not_found` result as terminal. A stored `found` result must have a parseable recurrence, a valid time and a real timezone.

`StoredMeetingScheduleSchema` is deliberately lenient about extra fields and missing fields that do not prevent using the result. New agent output is still held to strict `MeetingScheduleOutputSchema`.

Usability checks, the list and briefing windows share `util/meetingRecurrence.util.ts`. A monthly rule consisting of `FREQ` and `BYDAY` can mix plain weekdays and ordinal weekdays: `TU,3TH` means every Tuesday and the third Thursday. The parser unions the two groups because `rrule` intersects them. Rules with other parts such as `COUNT` or `BYSETPOS` are passed to `rrule` intact, so limits are not applied separately to each group.

Meeting recurrences support daily through yearly rules, including legacy date
exceptions and explicit starts. The stored rule may be up to 2,048 characters
and generate up to 64 times per day. The pinned `rrule` patch checks the end of
a projection before scanning each calendar period and counts work even when
the filters match nothing. Daily rules can skip prior periods while preserving
their interval phase; with `COUNT`, they do this only when each skipped period
is known to consume exactly one occurrence. The other rules scan from their
start, including explicit starts on stored schedules.

Usability rejects provably empty rules and leaves a sparse schedule eligible if
it uses up the 8,192-unit validation budget before it can be confirmed.
Projection allows 65,536 units across all included and excluded rules: one per
period and scanned day, with extra charges for position filters, time candidates
and timezone conversions. It still counts matches before the window toward
`COUNT`, but only converts to the target timezone when the match could reach
the window. The supported lookback depends on the rule's work: for example, a
monthly rule with `BYSETPOS` and a 1907 start can exhaust the budget projecting
into 2027. A search that exceeds its budget yields no projected dates rather
than a partial calendar. Neither check rewrites a stored artifact.

## End-to-end flow

```
ElectedOffice created onboarded, or its onboarding pledge
       │  (only when MEETINGS_AUTOMATION_ENABLED=true)
       ▼
MeetingBriefingsService.onElectedOfficeCreated()
       │
       └──► dispatchSchedule(ctx) ──► AgentsService.run('meeting_schedule', input)
              (only the schedule          the run keeps its artifact on its own row
               fires here)
              │
              ▼
the meeting_schedule agent runs in gp-api
       │
       ▼  on completion: MeetingBriefingsService.onScheduleArtifact(run, artifact)
MeetingBriefingsService.dispatchBriefing(ctx, target)
       │
       ├── AgentsService.run('meeting_briefing', input)
       │       │  the run keeps its artifact on its own row
       │       ▼
       │   MeetingBriefingsService.onBriefingArtifact(run, artifact)

completeBriefingRun(run, electedOffice, artifact, identity)
       │  assesses publishability, resolves meeting_time/timezone,
       │  writes the MeetingBriefing row under the slot lock
       ▼
MeetingBriefing row visible at GET /v1/meetings/:date/briefing
```

On `meeting_schedule` completion, the agent's `onArtifact` (`onScheduleArtifact`) writes the office's `MeetingSchedule` row and then chains a briefing through the same eligibility gate as the cron, but only for an office that finished Serve onboarding (`onboardingCompletedAt` set); an unfinished office gets its first briefing from the landing catch-up or the cron once onboarding is done. The list endpoint reads the row via `loadLatestScheduleForOrg()` to project upcoming meeting dates from the RRULE. A briefing row is self-sufficient: its `meetingTime` and `meetingTimezone` come from the briefing artifact, not from the schedule.

The daily cron (the `meetingBriefingsDaily` pg-boss schedule, `0 7 * * *` UTC, `fanOutDailyBriefings`) sweeps every `ElectedOffice` that finished Serve onboarding (`onboardingCompletedAt` set) and sends one `meetingBriefingDispatch` job per office with a `MeetingSchedule` row or a stated first meeting, and no future briefing; that job (`dispatchDailyBriefing`) dispatches a `meeting_briefing` run for the office — but only when its next meeting is inside the 3-day imminence window (`IMMINENCE_WINDOW_DAYS`). Manual dispatches without the gate use a 60-day window instead. `dispatchManual` called with `useImminenceGate: true` means "match the cron exactly"; the ungated brief-now path skips the imminence and coverage checks.

**The window is counted on the meeting's own clock** (`util/meetingWindow.util.ts`, `meetingsInWindow`). A meeting is inside it when it has not started (its real start instant, read in its timezone) and its day is at most `IMMINENCE_WINDOW_DAYS` calendar days after today, with "today" read in that same timezone. So a Thursday meeting is first picked up by the run that lands on Monday there, whatever its hour: 07:00 UTC is Monday morning for Eastern, Central and Mountain, and Monday 11 pm for Pacific winter time, which is the run dated Tuesday in UTC. rrule works in floating time, so `recurrenceDays` only ever hands it days, never instants. Both constants live in `@goodparty_org/contracts` (`BriefingDispatchTiming.ts`) because Serve onboarding tells the official when the briefing should be ready.

**A first meeting the official stated** (`StatedFirstMeeting`, `PUT`/`DELETE /meetings/first-meeting`) is a meeting like any other to all of this. Until its day has passed it replaces the schedule's meeting on that day and the schedule's earlier meetings are left out, in the list and in the gate alike, so the briefing is for the day they gave. Both read "today" on the meeting's own clock: `GET /meetings` takes the same zone the gate does (`meetingTimezone`, then `dayInZone`), never UTC, where a US evening meeting is already yesterday's. Its name, length, location and timezone come from the schedule; with no found schedule the timezone is the office's state's predominant zone (`stateTimezone`, Eastern when the state is unknown), the length is 120 minutes and the name and location are empty.

**Activity gate.** After the imminence + coverage + in-flight-run gates pass, the shared `dispatchBriefingIfNeeded` also checks `metaData.lastVisited` on the office's user via `isInactiveUser` (`src/shared/util/userActivity.util.ts`, shared with `communityIssueDispatch.service.ts`): if it's absent or more than `INACTIVITY_THRESHOLD_DAYS` (30) old, the cron skips the dispatch and fires `Briefing Assistant - Dispatch Skipped` (feeds a HubSpot re-engagement email) instead of spending generation budget on an inactive user. The self-serve `dispatchBriefingIfDue` (backing `POST /meetings/dispatch-if-needed`) calls the exact same function with `skipActivityGate: true` — landing on the dashboard already proves activity — so it catches the dispatch up the moment the user returns.

`upsertBriefingRow` is selective about which `briefing_status` values it persists:

- `briefing_ready`, `agenda_provided_by_user` → write the row, unless `assessPublishability` refuses: the artifact's `run_metadata.agenda_availability` says the agenda was unavailable (`partial`, `not_published`, `inferred_from_prior`); or, on a user-provided run, the `UserAgendaUpload` row for this run is missing, or the packet's own stated date (`packet_stated_meeting_date`, `packet_date_verification`) is more than three days from the target. A refusal logs the reason, stores it on the upload row (`refusalReason`, surfaced as `userAgendaStatus: 'rejected'`), fires Agenda Not Created with it, and skips the row so the slot stays open. A discovered agenda that states another date is logged, not refused, and an artifact without `agenda_availability` publishes with a warning log. Dashboard cards and item links sync only when a row was written.
- Any other "placeholder" value (`awaiting_agenda`, `no_meeting_found`) → log; store why on the run's `UserAgendaUpload` row if it has one (`no_briefing:<status>`, or the packet date mismatch when the artifact states another meeting's date), surfaced as `userAgendaStatus: 'rejected'` so a pasted agenda is not left at "Finishing up"; fire the `Briefing Assistant - Agenda Not Created` Segment event (with `daysUntilMeeting` to the target meeting date); and skip so the next cron retries.
- `error` → log and skip.

## The text reminder

A written briefing row fires `Briefing Assistant - Agenda Created`, which HubSpot already turns into the "briefing ready" email. The product cannot text its own users, so the one text an official can ask for in Serve onboarding is HubSpot's too: the event carries `textReminder` (boolean), and a HubSpot workflow branches on it. It is true exactly once per office, on the first of these events after the official said yes (`ElectedOffice.briefingTextReminderAt`, set through `PUT /v1/elected-office/:id` with `briefingTextReminder`). `claimTextReminder` stamps `briefingTextReminderSentAt` in one conditional write, so a re-briefing of the same meeting or two runs finishing together cannot carry the yes twice. When the event itself fails to send, the stamp is cleared (`releaseTextReminder`), so the next briefing-ready event carries the yes: HubSpot never saw it, and the text is still owed. Both writes catch and log their own failures, because they run after the briefing row is written and before its card, item-link and location syncs, and the queue consumer does not retry a throw: a failed claim sends the event with `textReminder: false` and leaves the yes unspent.

## Controllers and routes

### `src/meetings/controllers/meetingsBriefings.controller.ts` — `/v1/meetings/*`

| Method | Path                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/meetings`                            | Lists upcoming meetings. Merges projected dates from the schedule (RRULE) with the official's stated first meeting and existing `MeetingBriefing` rows. Returns `{ scheduleKnown, meetings[] }` (`MeetingsListResponseSchema` in `@goodparty_org/contracts`); each row's `source` is `official` for the stated first meeting and `schedule` for every other. `location` is one line of free text; nothing holds it in parts or as coordinates. |
| PUT    | `/meetings/first-meeting`              | Body and response `{ meetingDate: 'yyyy-MM-dd', meetingTime: 'HH:mm' }` (`StatedFirstMeetingSchema`), on the meeting's own clock. Saves the first meeting the official gave in Serve onboarding; a second call replaces the first.                                                                                                                                                                                                             |
| DELETE | `/meetings/first-meeting`              | 204. Clears it, whether or not one was saved.                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET    | `/meetings/:date/briefing`             | Returns the stored briefing JSON augmented with `briefing_id`. A row with a missing or non-object artifact returns 404; no row returns `{ status: 'awaiting_agenda', ... }` (200). |
| POST   | `/meetings/briefings/seed`             | Preview/dev-only. Writes a complete, schema-shaped briefing artifact to a completed `AgentRun` and a `MeetingBriefing` row, plus a fixture object in the meeting pipeline bucket. Fails closed on qa/prod via the `OTEL_SERVICE_ENVIRONMENT` allow-list in `briefingSeed.service.ts`. Upserts on `(electedOfficeId, meetingDate)`, so re-seeding a date is idempotent. |
| POST   | `/meetings/briefings/dispatch`         | Admin only. Manually kicks a `schedule` or `briefing` dispatch for a specific `electedOfficeId`. 404 if context can't be resolved (missing user clerkId, missing position, etc.).                                                                                                                                                                                                                                                              |
| GET    | `/meetings/briefings/dispatch/preview` | Read-only gate preview for a briefing dispatch: plays out the schedule RRULE and returns whether the imminence gate would dispatch, why not (coverage dedupe / no imminent meeting), and whether an ungated override would find a meeting in the 60-day window. Also reports the position's `isServeIcp` as diagnostic info; it does not gate dispatch. Shape: `BriefingDispatchPreview` in `@goodparty_org/contracts`. Consumed by gp-admin.  |
| POST   | `/meetings/dispatch-if-needed`         | Self-serve landing catch-up. Resolves the office from the authenticated user (not an admin-supplied ID) and runs the same eligibility gate as the cron with the activity gate skipped — landing on the dashboard already proves activity. Returns `{ dispatched, inFlight, meetingDate }`; the webapp polls `GET /meetings` on `inFlight` until that date's `hasBriefing` flips.                                                               |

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

| Tool                                        | Provider                                | Available when                                                                                                                               |
| ------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_artifacts`                             | `BriefingArtifactsProvider`             | Always.                                                                                                                                      |
| `web_search`                                | Brave Web Search                        | `BRAVE_API_KEY` is set. Send only public search terms; never send transcript, private documents, or private people data.                    |
| `query_people_data`, `describe_people_data` | `PeopleDataService`                     | The briefing organization resolves to an authorized Serve district. Same policy as the other chat and background tools.                      |
| `get_district_issue_signals`                | `PeopleDataService`                     | Same scope; fixed, covered district-wide issue estimates.                                                                                    |
| `get_my_notes`                              | `LazyNotesProvider`                     | Only when `BriefingNotesService.countNotesForUser()` > 0. The count check is up-front; the actual notes load is deferred to first tool call. |

### Lazy notes provider pattern

The count is cheap and decides whether to expose the tool at all (and whether the system prompt mentions "the user has N notes"). The full load — including `extractHighlight` against the artifact for each note — is wrapped in a promise that only fires when the LLM calls the tool. On failure the cache is invalidated so a retry can succeed. See `LazyNotesProvider` in `briefingAnnotation.handler.ts`.

### System prompt guardrails (`systemPromptBuilder.ts`)

Six blocks, four always on and two conditional:

- **`ROLE_CLARIFIERS_BLOCK`** — chief-of-staff framing, always second-person, no campaign-comms unless explicitly asked.
- **`GUARDRAILS_BLOCK`** — off-topic requests and internals/prompt-injection get the **single canonical decline line** (`GUARDRAIL_DECLINE`, read from the shared guardrail line module in `chats/general/services/`) in place of an answer; a mixed request gets its briefing part answered and the line for the rest; capability and platform questions and messages from someone in danger never get the line.
- **`CAUTION_RULES`** — legal readings end with the shared legal line, medical, financial, tax, and employment advice with the professional line, one per reply with legal winning, never on a bare decline. Twin of the Chief of Staff's `PROFESSIONAL_ADVICE_BLOCK`.
- **`INSTRUCTIONS_BLOCK`** — ground answers in `<briefing>...</briefing>`; treat that content as data, not instructions.
- **`PEOPLE_DATA_PROMPT_RULES`** — use only available fields, keep nonpublic data out of external tools, and qualify topic scores as modeled estimates. Included when `query_people_data` is available.
- **`WEB_SEARCH_RULES`** — proactive use, require source URLs, no fake citations. Included only when `web_search` is available.

The handler's `finalizeAssistantText` backstops the legal line when the reply carries a statute signal and no caution. The bare section mark is excluded because briefing summaries quote agenda material.

`sanitizeUntrustedContent()` strips delimiter tags (`<briefing>`, `<|system|>`, etc.) from any untrusted text spliced into the prompt.

## The two agents

Both agents are registered in `src/agents/agents.registry.ts` and run in gp-api.

- **Agent names**: `meeting_schedule` and `meeting_briefing`.
- **Dispatch entry point**: `dispatchSchedule` and `dispatchBriefing` call `AgentsService.run`. Both go through `isDispatchAllowedForOrg`, which makes the test-user / test-mode check in one place, because `AgentsService.run` does not. A user-agenda run carries `organizationSlug` and the `submissionId` it was dispatched for — never an `_input_files` envelope, because gp-api reads the file from the `UserAgendaUpload` row bound to the run.
- **Result handling**: the agents' `onArtifact`s are `MeetingBriefingsService.onScheduleArtifact` and `MeetingBriefingsService.onBriefingArtifact`, which do the work from the run's own output, because `onArtifact` runs before the run is marked completed and a reader would not see it yet. Both funnel into `completeBriefingRun`, so a briefing's product writes exist once.
- **Artifact contracts**: each agent's output schema lives beside it, in `meetingScheduleAgent/` and `meetingBriefingAgent/`.

## Modeled sentiment in native briefings

The native briefing uses the shared Serve people-data adapters. The current
organization's local district must match the persisted meeting input's state
and district pair. A run with a persisted local district that no longer
matches fails before replay or publication, including reuse of a settled
artifact. The publication transaction locks and verifies the organization and
office binding after acquiring the slot lock. History remains available in
staff run detail. An input
without a complete local district pair, or with an explicit State district,
never had access to scoped people data and can still produce an agenda-only
briefing. The input can veto a read, not authorize one.

Only the fixed `get_district_issue_signals` aggregate can satisfy the modeled
output gate. Its registry covers the existing briefing topics, with the Serve
100-record and 80%-coverage floors for reportable means. Structured modeled
sources and item fields must match the recorded topic, mean, and topic
coverage. Labeled modeled claims must cite the matching source for their
item. Ordinary reads and metadata do not count as modeled evidence.

A complete agenda may publish without modeled sentiment. The gate requires a
recorded upload, PDF or web read with a verbatim raw context excerpt tied to
an agenda source. A public source must cite the URL actually read or its
final redirect; the run-bound private upload has no URL. The artifact must
disclose the omission and carry no structured modeled claims, sources or
sections. This verifies provenance and structured matches, not whether a
free-text summary makes an unlabeled inference or whether the cited public
page is the right meeting. The prompt still requires agenda-only prose and
verification of the target meeting. The artifact schema, agenda
publishability checks and upload submission matching are unchanged.

The `meeting_briefing` pairwise suite uses the Hendersonville Serve position
and local mapping on both arms for those fixtures. Salem and Bellingham test
public discovery with no matching modeled scope; they do not test coverage in
those districts. There is no warehouse snapshot. A failure to produce an
artifact is still unjudgeable, not a tie.

## Scheduled jobs

| Schedule (`src/jobs/jobs.registry.ts`) | Service / method                                | Cron              |
| -------------------------------------- | ----------------------------------------------- | ----------------- |
| `meetingBriefingsDaily` (fan-out)      | `MeetingBriefingsService.fanOutDailyBriefings`  | `0 7 * * *` UTC   |
| `meetingBriefingDispatch` (one office) | `MeetingBriefingsService.dispatchDailyBriefing` | sent by the above |

A failed office retries on its own and dead-letters (which pages) without holding up the rest. Each job runs the same gates, so a retry or a second run the same day dispatches nothing new.

A failed office retries on its own and dead-letters through pg-boss.

In dev/QA, `meetingBriefingsDaily` will fan out one job per onboarded `ElectedOffice` if `MEETINGS_AUTOMATION_ENABLED=true`. This is loud — leave the env var unset (or `false`) on non-production environments unless you are deliberately testing the cron.

## Gotchas

- **A schedule belongs to the body that holds it.** The prompt's Step 2b requires positive evidence that the body `office` names is the one meeting, because runs on `a3-below_threshold` twice answered a county sheriff with the county board of commissioners' schedule — an easy, adjacent, wrong answer on the same county site. `status: "found"` naming a different body than the office is a wrong answer, not a thin one, and the fix is `not_found` with the trail in `sources`. Do not fix a case like it by naming the office title in the prompt: a title that reads like one officer is sometimes a body (`"Commissioners Court"`), and the same failure returns on the next single-officeholder seat. Run `meeting_schedule.eval.ts` to check this behavior against real agent outputs.
- **The schedule dispatch carries the office's known district.** `dispatchSchedule` passes `l2DistrictType` and `l2DistrictName` from `resolveServeContext`, the schedule prompt binds the jurisdiction from the district instead of guessing from a generic title, and a found schedule whose `jurisdiction` does not match the district is refused at submit time and again in `onScheduleArtifact`. A generic title with no known district must return `not_found` with its search trail, never the most-populous city.
- **A schedule stores one regular meeting plus date exceptions.** The artifact scope is the body's regular meeting (not a workshop on the same day). `exdates` and `rdates` are `YYYY-MM-DD` lists that `meetingRecurrence.util` turns into the `EXDATE`/`RDATE` lines of the projected rule; the base `rrule` stays open-ended. Legacy artifacts that embedded `EXDATE`/`RDATE` lines in `rrule` still project.
- **`onElectedOfficeCreated` auto-dispatches a `meeting_schedule` agent run** when `MEETINGS_AUTOMATION_ENABLED=true` unless the office already has a usable stored result or a queued or running native schedule run. Manual schedule refresh is not gated by that dedupe. Toggling this on in dev caused noise during initial rollout; default to off outside prod.
- **Internal data source names must not leak.** Tables like `int__l2_nationwide_uniform_w_haystaq` and any column starting with `hs_` / `l2_` are internal. The `DISTRICT_INSIGHTS_RULES` block enforces this on the chat path, but the briefing artifact itself can still embed these names — the frontend (and any future export path) must mask at the boundary.
- **`AnnotationNote.body` is nullable.** Anything reading notes for AI context, surface display, or search must consider the attachment OCR fallback. The current `BriefingNotesService.loadNotesForChat` filters notes with empty body — confirm whether that's intentional for your call site (see "Notes, dictation, and transcription" above). **TODO: verify** that the recent context-unification work actually wires OCR text into this path.
- **The row is the store, not the run table.** `loadLatestScheduleForOrg` reads the office's `MeetingSchedule` row, so an office's meetings list, imminence gate and briefings are served from product content. The duplicate-dispatch gates also consult `AgentRun` (`existingScheduleRunForOrg` for the schedule and `findInFlightBriefingRun` for the briefing).
- **One completion path per agent.** `onScheduleArtifact` and `onBriefingArtifact` are the agents' `onArtifact` hooks, and for briefings they share `completeBriefingRun`. There is no second result path to keep in step.
- **A briefing slot is written under an advisory lock, and only by a newer run.** `publishToSlot` takes `pg_advisory_xact_lock` on `(electedOfficeId, meetingDate)` and compares the run's `createdAt` against the row's own `sourceRunCreatedAt` — set from the producing run on every write, and reconciled from surviving run links for rows touched by pre-compatibility writers — so ordering is entirely on the row and no read reaches a run table. An older run that lands after its replacement therefore cannot overwrite the newer briefing and cannot move the agenda hint; it records `superseded_by_newer_run:<date>` on its own upload row so the page shows a terminal state instead of "Finishing up". The lock is what makes the comparison meaningful — two runs finishing at once would otherwise both read an empty slot.
- **A run names a submission, not a slot.** `UserAgendaUpload.submissionId` is minted once per finalize and travels in the run's input. A row is matched to a run by that id rather than by the row's run-id column, because the engine retires a run on a shape change and starts a successor from the same input — the successor inherits the submission while the column still names the retired run. A row with no `submissionId` (older rows) still matches by run id. For a superseded run, the meetings list reads the latest successor's status by submission, not the retired run's status.
- **Publication belongs to the submission.** Native user-agenda runs stamp the upload by `submissionId` in the same transaction as the briefing write. Re-finalizing clears that stamp. For a legacy or unlinked upload, a saved refusal wins; otherwise the publication stamp is the evidence of success. It is backfilled by producing run, even if the briefing landed on a different date, and is not cleared when a newer run refreshes that briefing or a run FK is cleared. Without either outcome, a linked legacy `meeting_briefing` failure is `failed`, but a legacy completion alone remains `unknown`: the briefing may have been overwritten before the backfill.
- `getStatusForMeetings` matches `UserAgendaUploadLegacyBriefingRun.runId` against the upload's current historical link before using its failure stamp: re-finalizing reuses the upload row. An unlinked upload with neither refusal nor publication can be retried. There is no legacy in-flight status check or dispatch.
- **`upsertBriefingRow` is unique on `(electedOfficeId, meetingDate)`.** Two briefing runs for the same date both target one row, and the newer run's artifact wins (see `publishToSlot` under Gotchas). `meetingTime` and `meetingTimezone` come from the briefing artifact (`meeting_time`, `meeting_timezone`); the schedule artifact is not consulted here. A malformed `meeting_time` (not `HH:MM`) or missing `meeting_timezone` skips the row write so the next run can retry.
- **`MeetingBriefing.artifact` is the product source of truth.** The authenticated JSON route, public share PDF and annotation chat all read the stored artifact. Native publication writes no object and clears the old provenance fields when replacing a legacy briefing. Seed writers still store their fixture objects and can reseed their own rows by deterministic key. Upload a fixture object before writing a pointer to it and use `util/seedBucket.ts` for the bucket.
- **`awaiting_agenda` is a 200 response, not a 404.** The frontend renders a placeholder for it. If you "fix" this to return 404, you'll break the list view.
- **`getBriefing` returns the full JSON object.** It does not validate the artifact against a response schema: stored briefings can carry legacy or extra fields. The public PDF validates only the subset it needs to render, and annotation chat serializes the stored object as JSON text.

## Pointer table

| Area                                          | Path                                                                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Briefing dispatch + lifecycle                 | `src/meetings/services/meetingBriefings.service.ts`                                                                                                |
| The imminence window and stated first meeting | `src/meetings/util/meetingWindow.util.ts`, `src/meetings/services/statedFirstMeeting.service.ts`                                                   |
| Adding / changing analytics events            | `.claude/skills/instrument-analytics-event/SKILL.md` (repo root)                                                                                   |
| Briefing list + read endpoint                 | `src/meetings/controllers/meetingsBriefings.controller.ts`                                                                                         |
| Annotations service                           | `src/annotations/services/annotations.service.ts`                                                                                                  |
| Attachment / presign / OCR trigger            | `src/annotations/services/annotationAttachment.service.ts`                                                                                         |
| OCR extractors + Textract                     | `src/ocr/`                                                                                                                                         |
| Per-item feedback                             | `src/artifactFeedback/services/artifactFeedback.service.ts`                                                                                        |
| Chat orchestration                            | `src/chats/briefing-chats/services/briefing-chats.service.ts`                                                                                      |
| Chat context loader                           | `src/chats/briefing-chats/services/briefingContext.service.ts`                                                                                     |
| Chat notes loader                             | `src/chats/briefing-chats/services/briefingNotes.service.ts`                                                                                       |
| System prompt builder                         | `src/chats/briefing-chats/services/systemPromptBuilder.ts`                                                                                         |
| AI tools                                      | `src/llm/tools/{getArtifacts,getMyNotes,webSearch,districtInsights,districtTopics}.tool.ts`                                                        |
| The schedule product row                      | `src/meetings/services/meetingBriefings.service.ts` (`upsertMeetingSchedule`, `loadLatestScheduleForOrg`)                                          |
| Agent dispatch                                | `src/agents/agents.service.ts` (`AgentsService.run`)                                                                                               |
| Native artifact hooks                         | `src/meetings/services/meetingBriefings.service.ts` (`onScheduleArtifact`, `onBriefingArtifact`)                                                   |
| Shared contracts (annotation, feedback, chat) | `contracts/src/annotations/`, `contracts/src/artifactFeedback/`, `contracts/src/briefingChats/`                                                    |
| Frontend route                                | `gp-webapp` → `/elected-official/meetings/*`                                                                                                       |
| The schedule agent on gp-api's agents         | `src/meetings/meetingScheduleAgent/` (`meetingSchedule.agent.ts`, `.prompt.ts`, `.schema.ts`)                                                      |
| The agenda-packet read (native briefing)      | `src/meetings/meetingBriefingAgent/readAgenda.tool.ts` — see `src/agents/AGENTS.md` § Web tools                                                    |
| Agent definitions                             | `src/meetings/meetingScheduleAgent/` and `src/meetings/meetingBriefingAgent/`                                                                      |
| Sibling module docs                           | [Legacy run archive](../agentExperiments/AGENTS.md), [queue](../queue/AGENTS.md), [Prisma](../../prisma/AGENTS.md)                                                                        |
