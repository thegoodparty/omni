# src/ordinances/ — ordinance drafting, QC, and the quality loop

Ordinance records for elected officials (Serve): CRUD + clarify answers, the
municipal-code sourcing pipeline, draft export, and **two coexisting quality
machines** — a manual single QC run and a pg-boss-driven improve loop. The chat
flow that authors drafts lives in `src/chats/general/ordinance-flow/`; this
module owns the records and everything that grades or revises them.

**Office-level framing:** the flow prompt is level-aware. `DistrictResolverService`
carries the position's BallotReady `level`; the handler threads it into
`OrdinanceFlowContext.officeLevel`, and `ordinanceFlowPrompt.ts` swaps every
municipal block for a bill/legislature variant when the office is `STATE` (or
`FEDERAL`): document vocabulary, the authority test (constitutional/federal
limits instead of state-preempts-municipal), current-law research (state
statutes, not the municipal `OrdinanceCodeRecord`), and the peer set for
comparables (other states; the card contract's `city` field carries the peer
state's name until the contract gains a jurisdiction shape). When the org's
position doesn't resolve, `officeLevel` is null and the flow defaults to the
municipal framing. The QC judge and reviser prompts are level-neutral
("enacting body", "legislative voice") so the quality loop never pushes a
state bill back into ordinance style.

## Key files

| File | Role |
|------|------|
| `controllers/ordinanceFlow.controller.ts` | All `/v1/ordinances` routes: CRUD, clarify answers, quality-report (manual run), quality-loop (start/cancel), quality-iterations, export |
| `ordinances.controller.ts` | `GET /organizations/:slug/ordinance-code` — persisted municipal-code record |
| `ordinances.constants.ts` | Loop constants (`MAX_QUALITY_LOOP_REVISIONS`, pinned `QUALITY_LOOP_MODELS`, timeouts), the shared `MANUAL_RUN_STALE_MINUTES` window, flag + env-var names |
| `services/ordinances.service.ts` | CRUD, `toResponse` (assembles `qualityRunStatus` + `qualityLoop`), manual QC claim-and-poll, loop pass-throughs, supersession hooks, manual-QC 409 while a loop runs |
| `services/ordinanceQualityLoop.service.ts` | Loop orchestrator: `start`/`cancel`/`supersedeOnEdit`/`handleStep`/`sweepStalled`/`listIterations` |
| `services/ordinanceQualityLoop.types.ts` | Start input/result, trigger, Segment event props |
| `services/ordinanceQualityReport.service.ts` | Six-check QC judge; returns `{ report, degradedCheckIds }`; exports `qualityReportInputHash` |
| `services/ordinanceDraftRevision.service.ts` | Reviser (editor-not-author): fixes only flagged checks, strict output schema, ≥50%-length guard → `OrdinanceRevisionGuardError`, resolves `sourceIdsToAdd` against on-record sources only |
| `findExistingOrdinancesAgent/` | `find_existing_ordinances`: the definition, the prompt and `readCodePdf` |
| `services/ordinanceDispatch.service.ts` | `ordinanceRefreshDaily` pg-boss schedule (`0 10 * * *` UTC) fanning out one `ordinanceRefreshDispatch` job per org, dispatching `find_existing_ordinances` (sourcing) for offices that finished Serve onboarding. Every gate reads `AgentRun` |
| `services/ordinanceCodePersist.service.ts` / `ordinanceCodeRead.service.ts` | Persist municipal-code records from a run; scope the owner-only REST read and read source artifacts for chat before cutover |
| `deploy/ordinanceTocBackfill.ts` | Verify and project TOCs from the records' exact producing sources before marking the environment ready for the Postgres chat reader |
| `services/ordinanceExport.service.ts` | PDF/DOCX draft export |

Cost tracking: the Ordinance record carries three per-draft token counters,
each split input/output — the interactive guided flow
(`flow_input_tokens`/`flow_output_tokens`, from `ordinanceFlow.handler`'s
`onTurnUsage` hook via the shared chat-stream `onUsage` callback), the manual
quality-report run (`qc_*`, from `runQualityReport`), and the improvement loop
(`loop_*`, from the loop's fenced QC + reviser writes). `draftTokenTotals` in
`services/ordinanceCost.util.ts` sums all three; that is the single per-draft
rollup — never add `OrdinanceQualityIteration.tokens` on top, since those rows
hold the same loop spend as per-pass detail (feeding the iterations endpoint's
`totalTokens`) and would double-count. Tokens are stored, not dollars; cost is
derived via the pricing map (`estimateCostUsd`) in the same util at read/log
time.

Prisma: `prisma/schema/ordinance.prisma` (both machines' columns) +
`prisma/schema/ordinanceQualityIteration.prisma` (per-pass history — the
handler's position-resolution substrate, the terminal best-restore source,
and the offline eval corpus; the webapp shows no outcome/history UI — per
the design, the quality report card is the only quality surface, so the
`quality-iterations` endpoint currently has no webapp consumer).

## Sourcing: one record, one writer (`find_existing_ordinances`)

`OrdinanceCodeRecord` carries a nullable `agentRunId`, and nullable
`artifactBucket`/`artifactKey` on records that reference an S3 artifact. New runs
keep output on the `AgentRun` row and publish nothing to S3
(`docs/adr/2026-12-02-ordinance-agent-runs-on-gp-api.md`).

- **Chat switches only after verified parity.** Until the environment has the
  `municipal-code-toc-v1` marker, `get_code_source` reads the legacy S3 or
  native `AgentRun` artifact as before. With the marker, it reads the verified
  source and its ordered children from the same Postgres snapshot. Both paths
  scope the read to the ordinance's office and omit `toc` for zero entries.
  The owner-only REST response does not expose it.
- **The writer replaces projections atomically.** The accepted record,
  `tocSourceRunId`, and `OrdinanceCodeTocEntry` rows commit under the same
  advisory lock. Entries follow zero-based `ordinal` and cascade with the
  record. An accepted result without a TOC clears the entries but still
  stamps the producing run; rejected results leave both unchanged.
- **Incomplete parity blocks only the chat cutover.** The release hook checks
  the exact historic S3 pointer (whose canonical key identifies the run even
  after its FK is cleared) or the linked native run. Stamps from the additive
  rollout alone are not proof. Completely pointerless rows with no entries
  preserve the old reader's no-TOC result. An unproven nonempty projection
  or a broken legacy pointer prevents the marker without clearing entries
  or blocking deployment. Once verified, the marker skips subsequent
  reconciliation. See [the TOC read decision](../../../../docs/adr/2026-12-07-ordinance-chat-reads-the-postgres-toc.md).
- **Only native runs count as in flight.** `onElectedOfficeCreated` also treats a
  persisted `OrdinanceCodeRecord` as completion, including a not-found result
  or a record with no native run. Only the scheduled refresh uses the
  record's age.
- **Refresh eligibility counts terminal legacy sourcing attempts.** A failed
  `find_existing_ordinances` run backs off for two days from its terminal
  `updatedAt`. A completion counts as an attempt even when the never-regress
  check did not advance the record; it shares the 60-day/14-day windows with
  native completions. Refresh reads the most recent completion and failure
  timestamps separately from `OrganizationLegacyAgentCoverage`, even when the
  organization has no code record.
- **The agent is the instruction with our runtime.** Input in the first
  message, the shared `webSearch` / `fetchPage` / `checkLink` / `renderPage`,
  `submitOutput` instead of the output file, no workspace. The access kit cannot
  be written here, so `code_capture` is always `{saved: false, files: []}`, the
  output schema refuses anything else, and `code_capture.note` carries the kit's
  value.
- **No codifier has a usable API here.** `api.municode.com` answers every
  request with Cloudflare's challenge, so Municode is reached through the same
  search as every other host, by its indexed library pages.
- **Two searches is a prompt rule, not a tool.** The shared `webSearch` is
  unchanged, so this agent gets the same result width as every other one.
- **`readCodePdf` is the one added capability.** `fetchPage` refuses binary
  content, and a consolidated code is often a PDF on the town's own site. It
  fetches through `AgentWebService` (same private-address guard on every hop) at
  a 50 MB cap and parses the text layer on a `worker_threads` thread, because
  pdfjs disables its own worker on Node. A scan with no text layer is `no_text`,
  never OCR'd. The fetch, the parse, the process's slot and the per-run cache
  are `agents/tools/pdfDocument.util.ts` + `pdfText.util.ts`, shared with
  `meeting_briefing`'s `readAgenda`; this tool is the public-web entry point
  and owns only its 50 MB cap.
- **Three PDF reads at once per process, and that is a memory bound, not an
  agent cap.** `agentRun`'s fleet-wide 100 counts runs to hold token flow
  against provider rate limits, on the assumption that a running run costs
  memory only for its conversation. A PDF read costs more: across 1002 real code
  PDFs the largest is 38 MB (p99 16.7 MB), and one read of it peaked near 281 MB
  of RSS. So a read — the fetch included, not just the parse, because the body
  is most of that memory — runs inside `withParseSlot`, the buffer is
  transferred to the worker instead of copied twice, and the worker gets a
  512 MB heap ceiling so a pathological file fails its own read rather than the
  task. A read is sized before it takes its slot, so a document past the 50 MB
  public cap (an uploaded agenda packet, up to 75 MB) holds every slot and runs
  alone. `pdfDocument.concurrency.test.ts` counts live workers against the limit
  across both tools and `readCodePdf.tool.test.ts` proves the fetch is inside
  the slot; a third test fails if the limit times the measured worst read stops
  fitting the task's budget. Revisit with
  [ADR-2026-11-19](../../../../docs/adr/2026-11-19-the-agent-run-cap-is-the-cap-per-task.md)
  if code PDFs start arriving far larger or a task still OOMs.
- **PDF reads share one 150 MB cache per process.** Paging through a document
  again in the same run slices its parsed text instead of fetching it. The
  cache evicts the least recently used text at the byte limit and drops entries
  idle for 15 minutes. A retry on another task can fetch the document again.
- **Ordering is by dispatch time.** The advisory lock, same-run replay check,
  stale-result rejection, never-regress and `verifiedAt` clamp live in
  `persistRecord`. It compares the incoming run to the record's
  `source_run_created_at`. The `ordinance_code_record_source_run_created_at`
  trigger stamps that timestamp when a provenance link is written during
  mixed deploys, including for workers that do not write the column. Deleting
  a linked run leaves the timestamp intact. Drop the trigger and its function
  before dropping `experiment_run`; native writes already set the timestamp.

## Two state machines — do not conflate them

| | **qualityRun\*** (manual, PR #863) | **qualityLoop\*** (job loop) |
|---|---|---|
| Columns | `qualityRunStatus/StartedAt/Error` (string status: `running`/`done`/`error`) | `qualityLoopStatus` (enum: `running` + 6 write-once terminals), `RunId`, `Iteration`, `UpdatedAt` + `OrdinanceQualityIteration` rows |
| Trigger | `POST :slug/quality-report` — atomic claim (10-min stale reclaim), in-process `void` runner, `claimedAt`-fenced writes; `GET` polls | auto (`saveDraft` hook — supersedes + restarts a running loop) or manual `POST :slug/quality-loop` (409 when running) |
| Work | one QC pass | QC → revise → QC …, up to `MAX_QUALITY_LOOP_REVISIONS`, one LLM step per job |
| Judge | two-model fallback | pinned `QUALITY_LOOP_MODELS` (no opus) — fallback would swap the judge mid-loop |

Coexistence rules:

- Loop QC steps write `qualityReport` directly (loop-fenced) and **never touch
  `qualityRun*` columns** — those belong to the manual path.
- Manual `startQualityReport` throws `ConflictException` while a loop is
  `running`.
- Loop `start()`'s claim WHERE excludes a **live** manual run (`running` with
  `startedAt` inside the 10-min stale window) → `manual_run_active`.

## Loop semantics (`ordinanceQualityLoop.service.ts`)

- `start()`: an **auto** trigger first fence-flips a running loop to
  `superseded_by_edit` — before any decline guard, because auto means the
  draft just changed, so a declined restart (kill switch, redline, status,
  already passing) must not leave a zombie run grading replaced inputs. A
  **manual** trigger on a running loop returns `already_running` without
  superseding. Then the guards: flag (`serve-ordinance-quality-loop`,
  checked once) → `ORDINANCE_QUALITY_LOOP_ENABLED` env → `status === draft`
  → no redline (`{-`/`{+`) → non-empty draft → not already passing for the
  current hash → no live manual run → atomic conditional-`updateMany`
  claim, in one transaction with the first step's job. A failed send rolls
  the claim back → `enqueue_failed`.
- `handleStep()`: receipt guards (missing/deleted/not-running/runId mismatch →
  ack-drop) → heartbeat `qualityLoopUpdatedAt` → **position resolution before
  any hash interpretation** (behind-frontier redelivery re-derives and
  re-enqueues the correct next step; only a frontier message with genuinely
  undone work may read a hash mismatch as a user edit → `superseded_by_edit`).
- Bar after each QC: flags 0 → `converged`; iteration ≥ max →
  `stopped_max_iterations`; flagged set not a **proper subset** of the
  previous → `stopped_not_improving` (flag→attention counts as resolved).
- Every `stopped_*` terminal restores the best iteration (fewest flags, tie
  fewest attentions, then earliest) — draft + its report — in the terminal
  write.
- Content-writing/success terminals (`converged`, `stopped_*`) carry two
  extra stale-draft guards: `evaluateBar` re-checks the current input hash
  against the frontier row's `inputHash` (the redelivered-frontier path
  skips the message-hash check), and the terminal `updateMany` fences on the
  graded `draftTitle`/`draftBody` — `saveDraft` persists the new draft
  before `start()` retires the old run, so the running fence alone can race
  it. Either rejection flips the run to `superseded_by_edit` (fenced on
  running + runId) and acks. `cancelled`/`failed`/`superseded_by_edit`
  flips are never content-fenced — ending a run must always be possible.
- All writes fenced on `(status running + runId)`; LLM-adjacent persists also
  fence `updatedAt` inside one `$transaction` (`optimisticLockingUpdate`
  can't join a transaction). Zero rows → re-read: status/runId changed →
  ownership truly lost → discard the LLM result, ack; still owned (a
  concurrent non-superseding write merely bumped `@updatedAt`) → return
  `false`, and the worker throws so pg-boss retries the step (a mid-revise
  twin that already advanced
  the frontier instead enqueues the next qc with the twin's hash). Terminals
  are write-once.
- Degraded QC (missing/placeholder checks) retries once — attempts live on
  the iteration row, never in the message. LLM throw → fenced `failed` + ack.
- `sweepStalled` (pg-boss schedule `ordinanceQualityLoopStallSweep`, `*/10`): `running` with `qualityLoopUpdatedAt` older
  than 30 min (or never set) → `failed`.
- Terminal → Segment `EVENTS.Ordinances.QualityLoopCompleted`.
- Supersession hooks: PATCH `update` (hash input or status-past-draft),
  `saveClarifyAnswer`, and chat tools `saveAuthority`/`saveComparables`/
  `saveExistingLaw` call `supersedeOnEdit`.
- A PATCH carrying only `lastViewedStep` (the flow chat recording the step on
  screen) is fenced on `updatedAt` and writes it back unchanged, so a position
  write never moves the list order or trips a loop fence; a concurrent edit
  fails the fence and the position is dropped.

## Job semantics

`ordinanceQualityLoopStep` (pg-boss, `src/jobs/jobs.registry.ts`; see
`src/jobs/AGENTS.md` for job-wide rules) — one job = **one LLM step**
(`phase: qc | revise`); the worker calls `handleStep`. Each step sends the
next with `enqueueStep`.

- Group = the ordinance id: serializes one ordinance's steps, parallel
  across ordinances.
- Sent with `sendMany` keyed `loopRunId:iteration:phase:attempt`, so a
  retried step that sends the same next step again adds nothing while the
  first copy is queued.
- One `AbortSignal.timeout(240_000)` per step + `retries: 1` per LLM call
  (`LlmService` treats AbortError as bail — no model cascade), inside the
  job's 10-minute timeout. The revise guard retry shares the step's signal,
  so it only spends what remains of the budget.
- The job's abort signal joins that budget: a step stopped by a deploy
  throws instead of failing the loop, and resumes on another task.
- Unexpected (non-LLM) errors throw → pg-boss retry (position resolution
  makes the retry safe) → dead letter after 3 attempts.

## Testing / DB safety

Loop and race tests run against **real Postgres via `useTestService()`**
(`.env.test` + testcontainers) — the fenced-write races are the point. Never
run `prisma migrate dev` / `migrate reset` / `db push` / seed against the
`.env` `DATABASE_URL` (shared dev DB); create migrations with
`prisma migrate diff` (see `prisma/CLAUDE.md`).
