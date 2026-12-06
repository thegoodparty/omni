# Agents

Background agents that run inside gp-api on the Vercel AI SDK. An agent is
one prompt, one model, its tools and an output schema. A run is one long
conversation: no stages. Chat agents stay on `src/chats` for now.

## Key files

| Path                            | What                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `agents.registry.ts`            | `AGENTS`: every agent by name. The name is the run's `agentName`                                                 |
| `defineAgent.ts`                | `AgentDefinition` and `defineAgent`                                                                              |
| `agents.service.ts`             | `AgentsService.run(name, input)` and the native agent worker                                                       |
| `aiSdkLoop.ts`                  | The loop: `streamText`, a row per step, `submitOutput`, nudges, budget                                           |
| `manifest.ts`                   | The run's manifest (agent schemas and tool contracts) and its `shapeHash`                                        |
| `agentMessages.ts`              | `AgentMessage` rows ↔ the AI SDK's messages, both ways                                                           |
| `agentRunSpans.ts`              | Grafana Agent Observability attributes and spans (`otel.ts` loads it)                                            |
| `agentModels.ts`                | Model id to provider model; tests swap in a mock model here                                                      |
| `tools/tool.ts`                 | `AgentTool`, `defineTool` and `ToolContext`                                                                      |
| `tools/webSearch.ts`            | Brave web search: ranked result URLs with titles and snippets                                                    |
| `tools/fetchPage.ts`            | A web page as markdown, 10,000 characters a call (`offset` reads on), and its own published date                 |
| `tools/checkLink.ts`            | HEAD status and final URL                                                                                        |
| `tools/renderPage.ts`           | Last resort: a page in an AgentCore managed browser, as markdown (10,000 characters), five a run                 |
| `tools/pdfDocument.util.ts`     | One PDF read for every agent: fetch (web or S3), parse, the process's slot, the per-run cache, paging             |
| `tools/pdfText.util.ts`         | The off-thread PDF text parser and the memory bound every document read shares                                  |
| `tools/agentBrowser.service.ts` | One AgentCore Browser session per render, stopped every time; one at a time and five a run                       |
| `tools/agentWeb.service.ts`     | Plain HTTP behind the private-address guard, on every redirect hop                                               |
| `tools/peopleData.ts` | Shared scoped people reads, metadata and deterministic district topic signals |
| `agentRunRoutes.controller.ts`  | `POST /v1/agents/:name/runs`, `GET /v1/agents/runs/:runId` — the judge's door, dev and previews only            |

Agents live with their product: `trending_issues` is
`src/communityIssues/trendingIssuesAgent/`, `top_community_issues` is
`src/communityIssues/topCommunityIssuesAgent/`, `meeting_briefing` is
`src/meetings/meetingBriefingAgent/`, `meeting_schedule` is
`src/meetings/meetingScheduleAgent/`, `campaign_tracker_tasks` is
`src/campaigns/campaignTracker/campaignTrackerTasksAgent/`,
`compliance_setup` is `src/campaigns/tcrCompliance/complianceSetupAgent/`,
`find_existing_ordinances` is `src/ordinances/findExistingOrdinancesAgent/`,
`opposition_research` is `src/campaignStrategy/oppositionResearch/`,
`opportunities_and_challenges` is
`src/campaignStrategy/opportunitiesAndChallengesAgent/`, and `self_research` is
`src/raceOpponent/selfResearchAgent/`.

## Adding an agent

```ts
// agents.registry.ts
export const AGENTS: Record<string, AgentDefinition> = {
  myAgent: defineAgent({
    input: z.object({ organizationSlug: z.string(), topic: z.string() }),
    output: MyOutputSchema,
    model: 'claude-sonnet-4-6',
    prompt: MY_PROMPT,
    tools: { webSearch, fetchPage },
    onArtifact: (artifact, run, { get }) =>
      get(MyService).save(artifact, run.runId),
  }),
}

await agentsService.run('myAgent', { organizationSlug, topic })
```

- `input` must carry `organizationSlug`: it owns the run. It is stored as
  JSON, so use JSON types (no `z.date()`).
- `tools` is a map keyed by tool name, as the AI SDK takes them. Build each
  one with `defineTool({ description, input, execute })`: `execute`'s input
  is inferred from `input`, and its second argument is the `ToolContext`.
- `output` is enforced when the model calls `submitOutput`. A miss returns
  Zod's list of what is wrong, not the whole input, and the model retries.
- **Modeled claims require a successful modeled data read.** A tool marked
  `readsWarehouse: true` makes `submitOutput` refuse while no such tool has
  returned `ok`. For shared people tools only `get_district_issue_signals` is
  marked; ordinary reads and metadata do not qualify. This is the PMF Engine
  broker's `NoDataQueriesSucceeded` gate, moved to the engine. The existing
  `dataRequiredUnless` carve-out lets an agent name a field and values for
  outputs that do not claim data. `meeting_briefing` also uses an output-aware
  exception after schema validation: a packet-grounded briefing can publish if
  it discloses the omission and carries no structured modeled evidence. See
  [Meetings](../meetings/AGENTS.md#modeled-sentiment-in-native-briefings).
- `onArtifact` saves the validated output where the product reads it. It
  can run twice for one run (a crash after it, before the run is marked
  complete), so make it an upsert. It also runs BEFORE the run is marked
  complete, so a re-chain it triggers still sees its own row as `running`: an
  in-flight dedup has to exclude `run.runId`.
- Optional `validateRun` receives the run id and phase: `before` just before
  the loop, `after` before artifact persistence and when resuming from an
  already saved artifact. Compliance uses the distinction to refuse a new
  attempt on a held filing but keep the rejection artifact of the run that
  owns the filing.
- An agent can return a `completion` directive to mark an accepted output as a
  product failure or start a delayed successor. The runner marks the predecessor
  superseded and queues the successor in one transaction. Use `onContinuation`
  to rebind product rows in that transaction, as `onSuperseded` does on a
  shape change. The successor starts
  a new conversation from its input and reads product state again. This is for
  waits on external state, not multiple stages within one agent run.
- `onFailure` is optional and runs only when the run ends `failed` after a
  completion decision or an exhausted attempt, after the row says so. A deploy
  shutdown does not invoke it. An
  agent whose product chains off its completion needs it, or a failed link
  leaves the next one waiting on a run that never lands. It gets
  `{ runId, input, error }`, and a hook that throws is logged without changing
  the failed row.
- A tool's `execute` gets `ToolContext`: `runId`, `stepKey` (stable across a
  resume of the same step, so key a write on `runId + stepKey`),
  `organizationSlug`, `signal` and `get` (any provider, as in a job worker).

## Web tools

`webSearch` is Brave Web Search, the endpoint and `BRAVE_API_KEY` the
ordinance flow already uses. The key is read at call time, so a missing key
is a tool result the model can work around rather than a boot failure. It is
the only search an agent gets: there is no provider-side web search, which
hands back opaque content the agent could not fetch and therefore could not
check a claim against. Its results are URLs and snippets only — a candidate
to read, never a source.

`fetchPage` and `checkLink` go through `AgentWebService`: plain HTTP, no
browser, 10 MB at most, five redirects, 30 seconds a request start to end. Redirects are followed by hand so
every hop is checked before it is requested: its URL (http or https, no
private or loopback IP literal, no `localhost`), and the address its
hostname resolves to, by `ssrfSafeLookup` when the connection opens.
`fetchPage` reads HTML and text; a PDF, a Word file or a page that needs
JavaScript comes back as a failure value. It also returns the page's own
`published` date, read from `article:published_time` and its kin, then
`<time datetime>`, then JSON-LD — an agent that has to put a source inside a
window dates it from the page, never from a search snippet. Failures are
values, never throws, so one bad URL does not end a run.

Reading a **document** is `pdfDocument.util`'s job, and every
agent that reads one goes through it: the fetch (the public web through
`AgentWebService`, or an S3 object), the parse on a `worker_threads` thread, the
process-wide parse limit, and the shared 150 MB parsed-text cache. Cache entries
are scoped to the run. Two tools sit on it today:
`readCodePdf` in `find_existing_ordinances` for a code published as a PDF, and
`readAgenda` in `meeting_briefing` for the packet an official uploaded — and a
read is sized before it takes its slot, so a 75 MB packet runs alone while
three 50 MB code PDFs share the limit between them
([ADR](../../../../docs/adr/2026-12-02-a-pdf-read-is-throttled-per-process.md)).
`readAgenda` takes no URL and no key: it finds its document by the run id and
the run's own org, so a run cannot read another office's packet, and a run its
upload row no longer names reads nothing. Both keep the parser's own
`-- n of m --` page markers and report `pagesTruncated` when the parse walked
fewer pages than the document has, distinct from `no_text` for a scan.

`renderPage` is the last resort for a page `fetchPage` could not read (403,
401, a bot check, no readable text), as the PMF Engine's Chromium render was.
`AgentBrowserService` opens an AgentCore Browser session on the managed
`aws.browser.v1` for each render and stops it in a `finally`, whatever
happened. A run's renders queue, so it holds one session at a time, and it
gets five (`MAX_RENDERS_PER_RUN`, counted in the process). Every document
request the rendered page's target makes, each redirect hop included, is
paused over CDP (`Fetch.enable`) and refused unless its URL passes
`fetchPage`'s checks and its hostname resolves to public addresses only.
Popups, out-of-process frames and the page's own XHRs are not intercepted,
and the browser does its own DNS lookup; that is acceptable because the
browser runs in AWS's network, not gp-api's, and only the page's text comes
back. The final URL is checked
again. The page is cut at 10 MB and the render ends at 60 seconds or on
`ctx.signal`. Failures are values (`blocked_host`, `render_limit`, `timeout`,
`browser_unavailable`, `http_error`, `no_text`, ...), and each one is the
`error.type` of its `execute_tool` span like any other tool's. The task
role's grant is in `deploy/index.ts`. `renderPage.live.test.ts` renders real
pages under `gp-engineer` when `RENDER_PAGE_LIVE=1`.

## People data

Register the tools with `agentPeopleTools('serve')` or `agentPeopleTools('win')`.
The runner provides the verified organization; no run-input field or tool
argument may choose the district or mart. The tools use the same policy as
chat (`src/peopleDb/AGENTS.md` § Agent reads).

Only `get_district_issue_signals` can satisfy the modeled output gate.
Metadata, row reads and suppressed or unavailable signals cannot back modeled
claims. The model-written SELECT never sees internal score columns.

People-data tool calls and results are stored in `AgentMessage` like any
other background tool. Retries replay the saved calls and results, and the
staff-only admin run detail reads the same parts. Agent logs and telemetry
omit private tool payloads. Prisma debug logs omit message query parameters,
and failed writes for agents with private people tools surface a safe error
without the payload. Chat SSE and chat history still use receipts.

## Moving a PMF Engine agent here

`trending_issues` is the template:

1. Register it in `AGENTS` under its experiment id, so every reader and gate
   that queries the PMF Engine's `ExperimentRun` rows of that `experimentType`
   has one that queries `AgentRun` rows of that `agentName` (see
   `communityIssueRead.service.ts` and
   `communityIssueDispatch.service.ts` for two that have been). A gate left on
   the old table is a duplicate-dispatch bug: it sees no runs and lets the type
   run again.
   - **The row shape lands first, in its own release.** The nullable provenance
     columns (an `agentRunId` beside `experimentRunId`) and the reader that
     copes with either — `artifact` JSONB first, the S3 object as fallback — go
     in a compatibility PR merged ahead of the migration, carrying no switch and
     no new writer, exactly the way `OrdinanceCodeRecord` and `MeetingBriefing`
     did. `migrate deploy` runs on each new task while the previous release's
     tasks are still draining, so a schema change and the code that depends on
     it in one deploy have a window only the old release can serve
     ([`docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md`](../../../docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md)).
     Landing the additive half alone leaves the migration PR purely code.
   - Those readers pick one table from `runsOnGpApi`, which makes the flip
     atomic. A migration's rollback is reverting its list lines, and that
     restores the old engine only if its readers can read that engine's runs.
     One that reads a single table cannot: a gate asks which run this org
     already has by org, agent type and status, and a run the other engine
     stored is invisible, so after a revert the gate dispatches a second one.
     `meeting_schedule`'s gate and latest-schedule read
     (`meetingBriefings.service.ts`) are that shape on main today.
   - So a migrating agent's readers are two-way first: the gate and the
     latest-run read query both `AgentRun` and `ExperimentRun` by org and agent
     type, and a read by id falls through to the other table, as
     `agentRunRoutes.service.ts`'s `read` does. This is the one place a
     migration departs from the readers already in, it belongs to the migration
     PR, and nothing checks it — the judge verdict never tests a revert.
2. The prompt is the experiment's `instruction.md` with the runtime parts
   swapped: input in the first message, our tools, `submitOutput` instead of
   the file and validator. Input and output schemas come from the manifest;
   leave out fields gp-api knows (the run id) and add them in `onArtifact`.
3. `onArtifact` calls the code that ingests the PMF Engine's artifact today.
4. The dispatcher calls `AgentsService.run` when `runsOnGpApi(name)`: the
   experiment ids in `AGENTS_ON_GP_API`, comma-separated, which
   `deploy/agentsOnGpApi.ts` sets per environment (`preview`, `dev`, `prod`).
   Unset means the PMF Engine, so the switch is per environment. Keep the
   test-user and test-mode check `ExperimentRunsService.dispatchRun` makes;
   `run` does not make it.
5. Add it to all three lists in `deploy/agentsOnGpApi.ts` in the same PR, with
   the agent, its readers and its judge suite — one PR is the whole migration.
   While that PR is open, dev runs `main`'s lists, so its `/judge-eval` reads
   the PMF Engine on the base arm and gp-api's engine on the preview; that
   verdict is the proof. Add a pairwise migration suite. See
   [Writing agent evals](../../../../docs/agent-evals.md).
6. Delete its `qa/` manifest under `packages/runbooks/experiments/`. QA
   checkers are not migrated.
7. If the agent's product row is the only place a run's outcome is read, the
   product's own read path settles it from the run table: `onArtifact` marks the
   row `completed`, and only a definition that declares `onFailure` flips it on a
   failed run — one that does not, or whose hook does not touch the row, leaves it
   `queued` forever and nothing would ever retry it. `self_research`'s
   `reconciledSelfRow` is that read path (`selfResearch.service.ts`), for an agent
   whose row its `onArtifact` owns but no `onFailure` does. Settle it from
   the run the row is *bound to*, not from the `runsOnGpApi` switch: the switch
   picks the engine for the next run, so checking it would strand every row
   bound during a rollback. Read that id in both run tables for the same reason,
   and read `superseded` in each engine's own vocabulary: the PMF Engine's sweep
   writes it on a predecessor whose successor shares the run id (still live),
   while `supersede` here starts a successor under a new id. Use `onSuperseded`
   if the row needs to follow the replacement: it rebinds the exact row before
   the successor can publish, without inferring which run replaced it.
   Settle only on the status the writing engine sets AFTER its persist: an
   `AgentRun` is `completed` after `onArtifact` returns, but a PMF
   `ExperimentRun` is `COMPLETED` before its consumer persists, so a read that
   settled on that would open the product's gate on a pass with no findings.
8. **Bind the run and the product row in one transaction on this engine.**
   `run()` creates the `AgentRun` and queues its job on the `tx` it is given, so
   a dispatch and a separate bind leave a window in which a worker persists an
   artifact for a row that does not name its run yet — and a persist that then
   falls back to the organization picks the wrong row. `selfResearch.service.ts`'s
   `dispatchRun` is the pattern.
9. An agent whose manifest fans out to researcher subagents has no equivalent
   here: a run is one long conversation
   ([`docs/adr/2026-11-14-background-agent-is-one-conversation-no-stages.md`](../../../../docs/adr/2026-11-14-background-agent-is-one-conversation-no-stages.md)),
   so the prompt works the categories in sequence. `self_research`'s six
   categories are that rewrite.

## How a run works

- `run()` validates the input and, in one transaction, creates the
  `AgentRun` (`agentName`, `organizationSlug`, status `queued`, `manifest`
  and its `shapeHash`, `input`) with the input as its first `AgentMessage`
  row, then sends the job to `agentRunCompat`. The transaction sets
  `app.compat_dispatch` and stamps `dispatchGeneration: 'compat'` so the
  rollout guards can distinguish older writers and runs.
- The compat queue keeps new work away from old tasks. Compat tasks still
  drain `agentRun`, capped at 10, and run `agentRunCompat`, capped at 50.
  Both have as many slots per task as their fleet cap. The shared worker
  (120-minute attempts, 5 attempts) loads the run's messages and
  calls the loop. Every message the loop writes is one `AgentMessage` row, in
  order: the assistant message (its text and tool calls) and, when tools ran,
  the tool message holding their results. Only assistant rows carry the model
  and its four token counts, because only they are a model call.
- A retry loads those rows and calls the loop again. Only completed steps are
  saved; a step in flight is redone. A saved accepted submit goes straight to
  artifact publication without a model call.
- A deploy aborts the job's signal with `JobShutdownError`: the loop stops
  after its current step and the job is requeued without spending an attempt,
  unless the step submitted the output and the run can finish. pg-boss's
  timeout aborts model and tool calls at once. An expired attempt can still
  checkpoint a step the SDK already finished, but does not start publication.
- Shape: `shapeHash` hashes the manifest's agent input and output schemas and
  registered tool names with their JSON input schemas, sorted by tool name.
  Tool descriptions, descriptive tool-input annotations, implementation and
  results are not hashed, nor are the prompt and model. If an attempt finds a
  different hash and the stored input still validates, it marks the run
  `superseded` and starts a fresh run with the same input. Incompatible input
  ends the old run as `failed` without queuing a replacement or changing its
  saved history. Unfinished runs stamped before tool contracts were added
  restart once on their next attempt if the stored input is still compatible.
  An agent with `onSuperseded` can atomically rebind product rows to the
  replacement in the transaction that queues it, as `opponent_research` does.
  See [the decision](../../../../docs/adr/2026-12-03-background-agent-fingerprints-include-tool-contracts.md).
- The step budget is 120 steps per run across all attempts.
- Ending: `completed` after `onArtifact`, or `failed` with `error` on a
  final attempt error, an explicit failed completion, or incompatible stored
  input. Errors thrown by the worker surface in the job queue's
  dead-letter and backed-up alerts; there is no separate output-failure metric.
- No cost is stored. Tokens live on the assistant rows and Grafana Agent
  Observability prices the calls; later analysis prices the stored tokens.

## Observability

Each attempt runs under an `invoke_agent <name>` span; each tool under
`execute_tool <name>`, following the OTel GenAI `gen_ai.execute_tool` span's
[Recording Errors](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/general/recording-errors.md)
rule: a tool that failed — returned `ok:false` or threw — sets status `ERROR`
and `error.type` to its code (`rejected`, `timeout`, `http_error`, ...),
`schema` or `no_data` for a refused `submitOutput`, `thrown` for a throw, and
`_OTHER` (that attribute's documented fallback) when there is no clean code.
A tool that worked sets neither, so its span reads `UNSET`. `error.type` is a
code and nothing else: a tool's reason field can be a URL, SQL or a message,
so a value that is not already a `[a-z0-9_]` code becomes `_OTHER`.
`agentRunSpanProcessor` stamps
`gen_ai.conversation.id` (the run id), `gen_ai.agent.name`,
`gen_ai.agent.version` (the shape hash) and `agento11y.record=true` on
every span inside the run, the AI SDK's model-call spans included, for
Grafana Agent Observability's OTLP path. Prompt and reply text are never
recorded.

## Tests

`agents.service.test.ts` is the pattern: register a test agent in `AGENTS`
for the file (and delete it after), `vi.spyOn(AgentModels, 'resolve')` to
return a `MockLanguageModelV3`, call `AgentsService.run`, then
`service.jobs.settle()` and assert on the rows.
`agents.service.shutdown.test.ts` stops a stand-in gp-api task mid-run to
prove a deploy stops the run after its current step.

## Reading a run from staff tooling

`admin/background-agent-runs` (`src/admin/backgroundAgentRuns`, `M2MOnly`) is
the read-only admin surface for these runs, and gp-admin's "Agent Run" page is
its one consumer. `GET /v1/admin/background-agent-runs` lists runs newest
first, filtered by `agentName`, `status`, `organizationSlug`, `createdAfter`
and `createdBefore`, paginated with `limit`/`offset`; duration is derived from
`startedAt`/`finishedAt` at read time. `GET /v1/admin/background-agent-runs/:runId`
returns the run plus its `AgentMessage` rows in `index` order, each with its
`parts` and, on assistant rows, the model and its four token counts. There is
no retry: re-running an agent from here would bypass the dispatcher's gates.
`admin/agent-runs` next door is the PMF Engine's `ExperimentRun` and does not
read this table. The shapes are in contracts `backgroundAgentRuns/`.

## The judge's run routes

`agentRunRoutes.controller.ts` is the only HTTP way to start any background
agent, on whichever engine will run it
([`docs/adr/2026-11-19-the-judge-reaches-agents-only-through-a-base-url.md`](../../../docs/adr/2026-11-19-the-judge-reaches-agents-only-through-a-base-url.md)).
The Universal Judge holds a base URL and a signed-in user and nothing else, and
these are the two routes it calls:

```
POST /v1/agents/:name/runs   { input }  -> { runId }
GET  /v1/agents/runs/:runId             -> { status, artifact, error }
```

- **Dev and previews only.** Both 404 on prod and qa
  (`isDevOnlyRouteEnabled`), the same gate as the community-issues seed.
- **The caller must belong to the org the input names.** Owner or membership,
  resolved the way `UseOrganizationGuard` resolves it; anyone else gets that
  guard's 404.
- **`POST` dispatches through `runsOnGpApi`**, the product's own per-agent
  switch: gp-api's agents when it is on, `ExperimentRunsService.dispatchRun`
  otherwise. It is the one caller that passes `allowTestUser: true`, because
  every judge run brings a new `@test.goodparty.org` user the product's
  dispatch guard would refuse. A preview names every agent in the registry in
  `AGENTS_ON_GP_API` (`deploy/agentsOnGpApi.ts`), so the candidate arm really
  runs gp-api's engine.
- **`GET` returns the artifact the same way from both.** An `AgentRun` keeps
  its artifact in the row; an `ExperimentRun` keeps S3 coordinates and the row
  is read through `S3Service.getFile`. `AWAITING_RESUME` reads as `failed`,
  because a judge run is never resumed: the resume loop re-dispatches through
  the test-user guard that only `POST` bypasses, so a parked judge run can only
  cycle the sweep until `MAX_RESUME_ATTEMPTS` fails it. The error says so.
- **`compliance_setup`** can be started by test users for an organization they
  own. Its pairwise suite uses a synthetic campaign per arm and the existing
  Vercel and Peerly mocks in dev and previews.
- **A suite writes one input, in the manifest's snake_case shape**, which is
  the shape every agent has. The route converts the keys to gp-api's
  camelCase when it dispatches to gp-api and fills `today` when the definition
  requires it. That conversion is the only place the two engines' vocabularies
  meet, and it goes away with the PMF Engine.
- **Nothing here reads a run's messages.** The judge grades the artifact; a
  transcript would be a second read route.
