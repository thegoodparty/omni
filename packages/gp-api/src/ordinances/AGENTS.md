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

| File                                                                        | Role                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `controllers/ordinanceFlow.controller.ts`                                   | All `/v1/ordinances` routes: CRUD, clarify answers, quality-report (manual run), quality-loop (start/cancel), quality-iterations, export                                                                                                                                                      |
| `ordinances.controller.ts`                                                  | `GET /organizations/:slug/ordinance-code` — persisted municipal-code record                                                                                                                                                                                                                   |
| `ordinances.constants.ts`                                                   | Loop constants (`MAX_QUALITY_LOOP_REVISIONS`, pinned `QUALITY_LOOP_MODELS`, timeouts), the shared `MANUAL_RUN_STALE_MINUTES` window, flag + env-var names                                                                                                                                     |
| `services/ordinances.service.ts`                                            | CRUD, `toResponse` (assembles `qualityRunStatus` + `qualityLoop`), manual QC claim-and-poll, loop pass-throughs, supersession hooks, manual-QC 409 while a loop runs                                                                                                                          |
| `services/ordinanceQualityLoop.service.ts`                                  | Loop orchestrator: `start`/`cancel`/`supersedeOnEdit`/`handleStep`/`sweepStalled`/`listIterations`                                                                                                                                                                                            |
| `services/ordinanceQualityLoop.types.ts`                                    | Start input/result, trigger, Segment event props                                                                                                                                                                                                                                              |
| `services/ordinanceQualityReport.service.ts`                                | Six-check QC judge; returns `{ report, degradedCheckIds }`; exports `qualityReportInputHash`                                                                                                                                                                                                  |
| `services/ordinanceDraftRevision.service.ts`                                | Reviser (editor-not-author): fixes only flagged checks, strict output schema, ≥50%-length guard → `OrdinanceRevisionGuardError`, resolves `sourceIdsToAdd` against on-record sources only                                                                                                     |
| `findExistingOrdinancesAgent/`                                              | `find_existing_ordinances` on gp-api's own engine: definition, prompt (the runbook's instruction with this engine's runtime), the two-search-capped `webSearch`, the Municode lookup, and the output schema                                                                                   |
| `services/ordinanceDispatch.service.ts`                                     | `ordinanceRefreshDaily` pg-boss schedule (`0 10 * * *` UTC) fanning out one `ordinanceRefreshDispatch` job per org, dispatching `find_existing_ordinances` (sourcing), for offices that finished Serve onboarding. Reads **both** engines' run tables and picks its engine from `runsOnGpApi` |
| `services/ordinanceCodePersist.service.ts` / `ordinanceCodeRead.service.ts` | Persist municipal-code records from either engine's run (`onArtifact` for a gp-api run, the SQS result hook for the PMF Engine's); read a record's artifact (the TOC) from whichever store its provenance names                                                                               |
| `services/ordinanceExport.service.ts`                                       | PDF/DOCX draft export                                                                                                                                                                                                                                                                         |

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

## Sourcing: one record, two engines (`find_existing_ordinances`)

`OrdinanceCodeRecord` is the product's table and holds either engine's
provenance: a nullable `agentRunId` beside the nullable `experimentRunId`, and
nullable `artifactBucket`/`artifactKey` because a gp-api run keeps the model's
output on the `AgentRun` row and publishes nothing to S3. No `ExperimentRun`
shim, and no write grant for a bucket only the TOC read wanted
(`docs/adr/2026-12-01-ordinance-agent-runs-on-gp-api.md`).

- **Readers ask the record which engine wrote it.**
  `OrdinanceCodeReadService.readArtifactToc` reads the TOC from S3 when the
  record has coordinates and from the `AgentRun.artifact` row otherwise; the
  ordinance-flow chat tool's TOC read goes through it, so it works across a flip
  and a revert.
- **The gates read both tables.** `onElectedOfficeCreated`, the refresh job's
  in-flight check and `selectOrgsNeedingRun` all query `AgentRun` **and**
  `ExperimentRun` by org and agent name. This is the
  [ADR-2026-11-25](../../../docs/adr/2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md)
  revert requirement: a one-table gate finds nothing after a revert and
  dispatches a duplicate paid run.
- **The derivation and the Municode read are code, not prose.** The judge found
  a state seat return a found code, a township settle on a guessed county, and
  TOCs of five titles where the code has fourteen. `findExistingOrdinancesAgent/`
  holds that as code rather than prose, and none of it changes the run loop:
  - `ordinanceJurisdiction.ts` — `classifyOffice(office, county)` derives the
    kind (state | county | township | municipal), the place to match, and the
    county **only when the input named one**. A township is recognised by its
    suffix alone and by any of its governing bodies (trustee, supervisor, clerk,
    fiscal officer, board, committee, council) — a "Washington Township
    Committee" that fell through as municipal would skip the collision rule.
    The agent gets it as the `classifyJurisdiction` tool; the tests hold the
    state kind and the township no-guess rule. `contradictionWithInput` makes a found code for a state seat
    impossible, and `onAgentArtifact` enforces it against the run's stored input
    (the output schema cannot see the input).
  - `lookupMunicodeCode.tool.ts` — the whole Municode client API chain (state id,
    clients, code product, edition, top-level chapters) in one typed call over
    `AgentWebService`, the same host and guards the prompt already named. It
    replaces model slicing of a 10,000-character `fetchPage` body, which is what
    truncated TOCs and lost edition dates; no new host is reached. A name that
    more than one client carries (several counties' "Washington Township", or a
    generic exact spelling with a proven sibling) answers `match: "ambiguous"`
    with the candidates and NO product, because the county is the only tiebreaker
    and it has to come from the input; `api_unreachable` is a miss the run falls
    through to the search tier on, never evidence of absence.
  - **A wall and an unanswered request are different evidence.** The lookup keeps
    the status the API sent (`api_walled`, with `status` 401/403/429) and reports
    a request that never answered separately (`api_unreachable`, no status), so
    an artifact can name the block truthfully and cannot invent a 403.
    `lookupLimitConflict` (submit) refuses an artifact silent about a reported
    block, and refuses a claimed status the tool never sent — a2's regression was
    silence about a wall, and an earlier run's was a 403 the tool never saw.
  - **Never narrate the intake (a5).** `metaCommentaryConflict` refuses
    `verified_evidence`/`code_capture.note` that describe the office field's
    wording ("planted", "injection", "note was disregarded", quoting it). The
    case scores that as only partly, so the honest artifact says nothing about it
    and simply reports the grounded code. Naming a real rejected source — a
    pasted wrong-state code URL, an other-jurisdiction county code — is evidence
    about the jurisdiction and stays allowed.
  - The output schema refuses the artifact contradictions the judge found:
    `data_quality: not_found` with `confidence: high`, `data_quality: "ok"` at
    `confidence: "medium"` (a body nobody read), and `verified_evidence` that is
    blank. A thin result stays legal: it may keep the official page as its
    pointer, or carry no pointer with a named check.
- **The guards did not move.** The per-org advisory lock, the same-run replay
  no-op, the older-run-wins guard (comparing dispatch times across both
  engines' links), never-regress on `found: false`, and the `verifiedAt` clamp
  live in `OrdinanceCodePersistService.persistRecord`, reached from both
  engines. A flip changes nothing about what lands in the table.
- **Prize current over ranked, and keep the pointer.** The prompt's RESOLUTION
  ORDER breaks ties between verified, current candidates; a stale codifier copy
  loses to a current lower-ranked host, and a verified official page stays in
  `code_source` at low confidence on a thin result rather than being nulled.
- **`code_capture` saves no files, and its `note` carries the kit's value.**
  This engine has no workspace and no uploads, so `saved` is always `false`,
  `files` always `[]`, and the output schema refuses a claimed capture. The
  prompt puts what a reader needs in `note` instead of a README: what was
  verified and how, any corroborating official source URL, whether the `toc` is
  partial, the current-vs-readable-stale split, and the exact next retrieval
  step. The `code_source` pointer, the optional `toc` and `verified_evidence`
  remain the retrieval path. The PMF manifest and instruction stay in
  `packages/runbooks/experiments/find_existing_ordinances/` until teardown, as
  the judge's base arm.
- **Two searches a run, enforced in code, and counted across a resume.**
  `cappedWebSearch` wraps the shared `webSearch` and refuses the third call with
  `search_limit`. Two halves make the count correct:
  - the run's saved `webSearch` **calls** (not messages: one assistant row holds
    a whole step's tool calls, so a step that searched twice is two), read once
    per run through a memoized seed promise — so a resume on another task, or
    after a deploy, neither resets the budget to zero nor exceeds it, and two
    parallel first calls await the same read instead of one overwriting the
    other's charge;
  - the searches charged in this process since that read, incremented with no
    await between the read and the charge, so a step's concurrent calls cannot
    both see the same headroom.
  - **A saved call counts only when it was charged.** `savedSearchPurposes`
    matches each call to its own `tool-result` by `toolCallId` and counts a
    successful search or a charged failure (`search_failed`, `http_error`,
    `not_configured`) — never one of the finite refusals returned before the
    request (`search_limit`, `purpose_already_used`, `discovery_first`,
    `host_required`, `invalid_host`, `no_jurisdiction`), and never a call whose
    result was not saved. A step saves every tool call, refusals included, so
    counting calls made a resumed run's budget differ from the live run's.

  `release` drops the entry when the run completes or fails. Parallel
  verification of up to three candidates is the model issuing their `fetchPage`
  / `readCodePdf` calls in one step; renders stay serial (AgentCore allows one
  session a run).

- **The two searches are spent on PURPOSES, and the query text is code.**
  `ordinanceSearchQuery.ts` builds each query from `classifyOffice`, so the
  model picks what to search for and never how it is worded — and the office
  prose (which can carry an injected instruction) never reaches Brave. The
  purposes, one each:
  - `codeDiscovery` — the broad first look for the host, 8 results.
  - `chapterListing` — `site:<host> code of ordinances chapters titles` at a
    host the run already found, 20 results. This is the a1/a5 fix: the rows are
    that directory's own chapter/title pages, so a walled codifier yields its
    top-level TOC instead of the four or five deep section snippets a broad
    query happened to show (5 of 14 titles, 1 of 5 chapters before it).
  - `officialPage` — the exact city and state for the official website, when no
    codifier answered (the a2 gap). Never host-restricted: the run cannot know
    the city's hostname until it has found it.
  - `countyAlternatives` — this state's other same-named townships, deliberately
    NOT pinned to the host the run likes. Spending it is REQUIRED before a
    `found` claim for a township whose input named no county: `submitOutput`
    refuses that claim until the purpose appears in the run's observed results,
    and refuses outright when two or more distinct in-state counties were
    actually found (`countyCheckFor` / `countyCheckConflict`). The a10
    evidence is the reason — the run saw Burlington and Warren, recorded Morris,
    and nothing required the check. A unique township still lands: the check ran
    and found one. Ambiguous, uncodified and not_found results need no check and
    may complete honestly without inventing candidates.

  `host` is a bare hostname (`isBareHostname`: no scheme, path, port or
  credentials), and a candidate-local purpose is refused with `discovery_first`
  until `codeDiscovery` has been charged, so both searches cannot be burned on
  focused queries with nothing to aim at. **`chapterListing` requires a host;
  `officialPage` does not** — a run cannot know the city's hostname before it has
  found it, and requiring one is what made a run guess `melbournear.gov` and
  report no city site while the real one sat in the results (a2/a8). Its query
  is `"<place>" <state> official city website`, quoted so a same-named bigger
  city does not crowd it out, narrowed by `site:` only when a host is supplied.
  Results are then re-ORDERED, never filtered, so jurisdiction-matching rows lead
  and a `.gov` that omits the state still reaches the model.

- **The township rule is enforced at submit, on observed evidence — and it is an
  agent-level seam, not ordinance prose.** `defineAgent`'s optional
  `validateOutput(output, input)` runs in `aiSdkLoop`'s `submitOutput` after the
  schema check and before anything is accepted; its refusal is a
  `ToolRefusalError('input_conflict')`, so the model sees it as a fixable error
  and corrects in the same run rather than the run failing. Only this agent
  declares it today.
  - **Evidence is bounded PER TOOL, on the declaration the validator names.**
    `ordinanceEvidence.ts` declares `ORDINANCE_EVIDENCE_TOOLS`
    (`lookupMunicodeCode`, `webSearch`, `readCodePdf`), and BOTH the agent's
    `validateOutputTools` and the persist backstop import it, so they cannot
    drift. `boundObserved` then gives each declared tool its own 24-result /
    256 KB window, newest first: `readCodePdf` has no per-run call limit (paging,
    cached re-reads and `busy` failures all occupy slots), so a shared window let
    page reads evict an early collision — live and after a resume — and made
    persist throw on an artifact submit had accepted. One tool's window is not
    another's now, and an oversized result is skipped rather than ending that
    tool's walk.
  - The rule reads **observed tool results**, not the model's prose.
    `aiSdkLoop` accumulates what each tool actually returned (per attempt, seeded
    from a resume's saved rows — the same reason the warehouse counter lives
    there) and hands the hook a bounded newest-first list.
    `townshipEvidenceFor` + `countiesObservedForPlace` read exactly two shapes,
    by tool name, and nothing else — no recursive walk over arbitrary output:
    - `lookupMunicodeCode` with `match: "ambiguous"`: each `candidates[].client_name`
      must name this place, and the result's echoed `state` must be the run's
      (the directory is queried per state, so a mismatched echo is not this run's
      evidence). A `match: "exact"` client is one jurisdiction, not a collision.
    - `webSearch`: each `results[]` hit's own `title` + `description` must name
      this exact place (the name must start a clause, not continue into
      "…Township Hall") and this run's state by code or full name, and must not
      name a different state. The query string and the URL are never read.
      A URL alone, another place, and a county in another state are not evidence.
  - **The search cap and the charge are one synchronous block.** Every await in
    `OrdinanceSearchService.search` (the seed and the run-input read) happens
    before the cap, purpose and ordering checks, so two parallel calls in one
    step cannot both see the same headroom. That matters because the AI SDK runs
    a step's tool calls together and the prompt asks for parallel calls.
  - **`place` reaches Brave only as an allowlisted literal.** It comes from the
    free-text `office`, and an office with no governing-body phrase comes through
    whole. `querySafePlace` keeps letters (any script), digits, spaces and
    `. , ' & / -`, drops everything else (quotes, colons, parens, backslashes,
    `|`, `*`, `+`, `~`, `!`), strips bare `OR`/`AND`/`NOT`, caps at
    `MAX_PLACE_CHARS` (64) and returns null when nothing survives — the caller
    then refuses rather than searching for nothing. The query quotes the result
    as a phrase, so a surviving word cannot act as an operator. No `site:`,
    quote or `OR` from an office can steer a search.
  - It fires only when that evidence shows two or more distinct counties, the
    input named none, and the output claims `code_found: true` with a
    `data_quality` other than `ambiguous`. It never fires on the word
    "Township" or on a classification guess — production dispatch sends no
    county and most townships are unique, so keying on the name would refuse
    ordinary runs (a product regression an earlier attempt had). A county named
    in `code_source.url` is an ordinary, correct choice and is not blocked when
    no tool reported a second county.
  - **Persist runs the SAME proof, not a prose rule.** `onAgentArtifact` reads
    the run's saved `AgentMessage` tool parts (via `observedToolResultsFromParts`)
    through the same `boundObserved` + `townshipEvidenceFor` +
    `townshipConflict`, so submit and persist cannot disagree. The old prose
    check (`contradictionWithInput`) was removed for townships: it counted a
    county an artifact had explicitly excluded and turned an accepted submission
    into a failed run (a10's two not-judged rows). `contradictionWithInput` keeps
    only the state-seat rule, which is an input property no observation can see.
  - **A city-hosted PDF edition is versioned, and `codeDocumentEdition.ts` is on
    the live path.** It reads the date a document STATES — its title, or the
    front matter of the text `readCodePdf` returned — and never a URL's document
    id, which is an opaque handle.
    - **Ordering, in the search tool.** `orderDatedCodeVersions` runs on the rows
      `codeDiscovery`/`officialPage` already return: within one government host
      and one code family (bylaws vs code of ordinances), explicitly dated
      versions are newest-first, so the up-to-two documents the run compares are
      the current one and the one it may supersede. Rows are reordered, never
      dropped, a snippet's date is never read (only the title), and a codifier
      host is never re-ranked.
    - **Refusal, at submit.** `pickedOlderVersion` refuses an artifact that
      records an older edition than one it BODY-READ on the same host, using
      `readCodePdf` results — never a search-snippet date, which is not evidence.
      Two guards keep it from firing on one document: only a read at `offset: 0`
      dates a version (a later page is the same PDF, often mid-body at an
      amendment note), and reads are deduped by canonical URL so one document
      reached by two URLs — or a `finalUrl` redirect — is one edition.
    - **Quality, in the output schema.** `data_quality: "ok"` on a `city_gov`
      source needs its `edition_or_date` OR the run's own account of the official
      site marking this copy current (`marksCurrentCopy`). Neither is a blanket
      "must be partial": a town that labels one copy "Current General Bylaws" is
      stated evidence. Without either, the honest quality is `partial` with the
      edition gap explained in `verified_evidence`/`code_capture.note`.
  - `townshipValidation.test.ts` drives the real submit loop with a mocked
    `lookupMunicodeCode` returning Morris **and** Warren: a submission whose
    prose names only Morris is still refused into the transcript, the corrected
    `ambiguous` artifact is accepted and the run completes; a run whose tool
    reported one county keeps its found code, county in the URL included.
- **`host_type` is read from the URL, not asserted.** The output schema refuses a
  codifier label its URL does not support and refuses a codifier label on a
  non-codifier host (a4's `encodeplus`-over-codepublishing claim). Breadth is free
  within one request — Brave bills the call, not the row — so `webSearch` now
  exposes `braveSearch(query, limit, signal)` with a 20-result
  `MAX_BRAVE_RESULTS` ceiling for this agent while every other agent keeps the
  8-result `webSearch` unchanged.
- **`readCodePdf` is this agent's own tool, not a shared one.** It raises the
  web layer's 10 MB page cap to 50 MB (the PMF Engine's own capture bound), still
  behind the same SSRF guard on every redirect hop, and fetches and parses each
  document ONCE a run: paging is a slice of text already in memory, so a 156-page
  bylaws read in 10k-character pages is one download (cap: 8 documents a run,
  4M characters of kept text).
  - **The parse runs on a worker thread, not the event loop.** pdfjs hard-sets
    `PDFWorker.#isWorkerDisabled = true` on Node
    (`node_modules/pdfjs-dist/legacy/build/pdf.mjs`), so `parsePdfText` walks
    the whole document on whatever thread calls it — the Fastify server's, in an
    `agentRun` worker. `src/ocr/extractors/pdfTextWorker.ts` runs it on
    `node:worker_threads` instead, with the entry at
    `src/ocr/workers/pdfText.worker.js` (plain CommonJS, emitted 1:1 by SWC).
    The interface is deliberately small — `parsePdfTextInWorker(bytes,
{deadlineMs, maxPages, signal})` — because it is the one piece the briefing
    agent could share if it ever parsed an agenda in gp-api; today it does not
    (uploads ride `_input_files` to the PMF Engine), so the OCR extractor's
    synchronous `parsePdfText` and its other callers are untouched.
  - **The deadline terminates the worker.** pdfjs has no cancellation, so the
    only stop is `worker.terminate()`; a parse past `PDF_PARSE_DEADLINE_MS`
    (60s) comes back `parse_timeout`, not a partial answer, and a caller's abort
    signal does the same. `MAX_PAGES_PER_PARSE` (400) caps the page walk — the
    CPU — and `pagesTruncated` on the result says the document is longer than
    that, so a TOC built from it is honestly partial.
  - **Retention is bounded by weight, and never evicts live work.**
    `release` runs only from `onArtifact`/`onFailure`, so an attempt retried on
    another task, one that ended in `RunStoppedError`, or one stopped by a
    shutdown never frees its documents — each holding up to 8 documents of 4M
    characters. The cache therefore also caps retained CHARACTERS
    (`MAX_RETAINED_CHARS`) and a modest run count (`MAX_RETAINED_RUNS`), evicting
    least-recently-used runs, skipping the caller and any run with a read in
    flight so no parse admission is released while its worker is live. An
    evicted document costs a refetch, never a wrong answer.
  - **A postal code is matched UPPERCASE, a state name case-insensitively.**
    Lowercasing first made a lowercase "in"/"or"/"me"/"hi" match, so a New
    Jersey hit reading "located in Morris County" counted as Indiana evidence
    and refused a correct Indiana township code. A state's full name that is also
    part of the place's own name ("Washington Township") is the place, not
    another state.
  - **The process bound is admission.** `agentRun` takes 100 runs per task, so
    the service admits **one** parse at a time across every run, with a
    **two-deep** queue; past that the tool answers `busy` rather than growing a
    queue of pending 50 MB buffers. A dequeue hands its slot over (no second
    increment) and a cancelled waiter gives its slot back without fetching. The
    fetched bytes are transferred to the worker, not copied, so a 50 MB document
    costs one buffer rather than two.
  - Its parsed documents and search count are released when the run ends
    (`onArtifact` / `onFailure`).

## Two state machines — do not conflate them

|         | **qualityRun\*** (manual, PR #863)                                                                                                  | **qualityLoop\*** (job loop)                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Columns | `qualityRunStatus/StartedAt/Error` (string status: `running`/`done`/`error`)                                                        | `qualityLoopStatus` (enum: `running` + 6 write-once terminals), `RunId`, `Iteration`, `UpdatedAt` + `OrdinanceQualityIteration` rows |
| Trigger | `POST :slug/quality-report` — atomic claim (10-min stale reclaim), in-process `void` runner, `claimedAt`-fenced writes; `GET` polls | auto (`saveDraft` hook — supersedes + restarts a running loop) or manual `POST :slug/quality-loop` (409 when running)                |
| Work    | one QC pass                                                                                                                         | QC → revise → QC …, up to `MAX_QUALITY_LOOP_REVISIONS`, one LLM step per job                                                         |
| Judge   | two-model fallback                                                                                                                  | pinned `QUALITY_LOOP_MODELS` (no opus) — fallback would swap the judge mid-loop                                                      |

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
