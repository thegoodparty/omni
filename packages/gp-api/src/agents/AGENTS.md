# Agents

Background agents that run inside gp-api on the Vercel AI SDK. An agent is
one prompt, one model, its tools and an output schema. A run is one long
conversation with no stages. For chat, see the [chat architecture](../../../../docs/cap-interactive-agents.md).

## Key files

| Path                            | What                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `agents.registry.ts`            | `AGENTS`: every agent by name. The name is the run's `agentName`                                              |
| `defineAgent.ts`                | `AgentDefinition` and `defineAgent`                                                                           |
| `agents.service.ts`             | `AgentsService.run(name, input)` and the `agentRun` worker                                                    |
| `aiSdkLoop.ts`                  | The loop: `streamText`, a row per step, `submitOutput`, nudges, budget                                        |
| `manifest.ts`                   | The run's manifest (agent schemas and tool contracts) and its `shapeHash`                                     |
| `agentMessages.ts`              | `AgentMessage` rows ↔ the AI SDK's messages, both ways                                                        |
| `agentRunSpans.ts`              | Grafana Agent Observability attributes and spans (`otel.ts` loads it)                                         |
| `agentModels.ts`                | Model id to provider model; tests swap in a mock model here                                                   |
| `tools/tool.ts`                 | `AgentTool`, `defineTool` and `ToolContext`                                                                   |
| `tools/webSearch.ts`            | Brave web search: ranked result URLs with titles and snippets (`searchWeb`)                                   |
| `tools/fetchPage.ts`            | A web page as markdown, 10,000 characters a call (`offset` reads on), and its own published date (`readPage`) |
| `tools/checkLink.ts`            | HEAD status and final URL                                                                                     |
| `tools/renderPage.ts`           | Last resort: a page in an AgentCore managed browser, as markdown (10,000 characters), five a run              |
| `tools/pdfDocument.util.ts`     | One PDF read for every agent: fetch (web or S3), parse, the process's slot, the per-run cache, paging         |
| `tools/pdfText.util.ts`         | The off-thread PDF text parser and the memory bound every document read shares                                |
| `tools/agentBrowser.service.ts` | One AgentCore Browser session per render, stopped every time; one at a time and five a run                    |
| `tools/agentWeb.service.ts`     | Plain HTTP behind the private-address guard, on every redirect hop                                            |
| `tools/peopleData.ts`           | Shared scoped people reads, metadata and deterministic district topic signals                                 |
| `agentRunRoutes.controller.ts`  | `POST /v1/agents/:name/runs`, `GET /v1/agents/runs/:runId` — the judge's door, dev and previews only          |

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

## Definition and hooks

```ts
// agents.registry.ts
export const AGENTS: Record<string, AgentDefinition> = {
  myAgent: defineAgent({
    allowDeadLetterRedrive: false,
    input: z.object({ organizationSlug: z.string(), topic: z.string() }),
    output: MyOutputSchema,
    model: 'bedrock.anthropic.claude-sonnet-4-6',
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
- `validateOutput` runs after schema validation and before `submitOutput`
  accepts the artifact. It receives the parsed output and the run's parsed
  input; returning a message refuses the submission so the model can fix it.
  `meeting_schedule` uses it to reject a found schedule whose jurisdiction
  does not match the office's known district.
- **Modeled claims require a successful modeled data read.** A tool marked
  `readsWarehouse: true` makes `submitOutput` refuse while no such tool has
  returned `ok`. For shared people tools only `get_district_issue_signals` is
  marked; ordinary reads and metadata do not qualify. The
  `dataRequiredUnless` carve-out lets an agent name a field and values for
  outputs that do not claim data. `meeting_briefing` also uses an output-aware
  exception after schema validation: a packet-grounded briefing can publish if
  it discloses the omission and carries no structured modeled evidence. See
  [Meetings](../meetings/AGENTS.md#modeled-sentiment-in-native-briefings).
- `validateRun` receives the `runId` and `phase`: `before` entering the model
  loop, then `after` before saving output. A resumed attempt with a stored
  artifact validates in the `after` phase before delivering that artifact.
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
- Every agent must set `allowDeadLetterRedrive` explicitly. Set it to `true`
  only when staff can reopen the same failed run after its failure hook and
  any newer product work. Check that the failure hook and product writes are
  safe to repeat and that stale work cannot replace a newer result. Redrive
  itself does not call the hook, but a second terminal failure does, with the
  same run ID. `false` keeps the dead letter for product-specific recovery.
  This setting does not change automatic job retries or redrive of a run
  that never reached `failed`.
- A tool's `execute` gets `ToolContext`: `runId`, `stepKey` (stable across a
  resume of the same step, so key a write on `runId + stepKey`),
  `organizationSlug`, `signal` and `get` (any provider, as in a job worker).

## Dead-letter redrive policy by agent

| Agent                                                 | Reopen failed run? | Why                                                                                                                           |
| ----------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `meeting_briefing`                                    | Yes                | The writer rechecks ownership and won’t overwrite a newer briefing. The failure hook only releases cached documents.          |
| `meeting_schedule`                                    | Yes                | The schedule write rejects older results before it can chain another briefing.                                                |
| `find_existing_ordinances`                            | Yes                | The writer takes an organization lock and rejects stale or repeated results. The failure hook only releases cached documents. |
| `opposition_research`, `opportunities_and_challenges` | Yes                | Each section accepts writes only from its current run, and the tracker bootstrap is idempotent.                               |
| `race_opponent_collection`                            | Yes                | The writer locks the campaign and checks its current collection run before replacing rows.                                    |
| `campaign_tracker_tasks`                              | No                 | An old result can append as the latest task generation.                                                                       |
| `compliance_setup`                                    | No                 | The product retry checks eligibility and binds a fresh run to the filing. Generic redrive cannot do that.                     |
| `top_community_issues`, `trending_issues`             | No                 | An old result can archive issues from a newer generation.                                                                     |
| `opponent_research`                                   | No                 | The failure hook marks the research row failed, and the artifact writer won’t reopen that row.                                |
| `race_opponent_actions`, `race_opponent_summary`      | No                 | Failure can trigger replacement work, and old results can overwrite newer rows.                                               |
| `self_research`                                       | No                 | The ownership check happens before the findings are fetched and isn’t repeated at the write.                                  |

## Web tools

`webSearch` is Brave Web Search, the endpoint and `BRAVE_API_KEY` the
ordinance flow already uses. It is one schema, one executor and one Brave
client for every caller: the background agents below, the interactive chats,
and the one-off research flows in `llm/webGroundedCompletion.service.ts`. The
key is read at call time, so a missing key
is a tool result the model can work around rather than a boot failure. It is
the only search an agent gets: there is no provider-side web search, which
hands back opaque content the agent could not fetch and therefore could not
check a claim against. Its results are URLs and snippets only — a candidate
to read, never a source. An agent has no per-search cap: its run's step
budget is the bound. Interactive chat adds the five-search cap, in
`chats/services/chatWebSearch.tool.ts`, scoped to one turn.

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
401, a bot check, no readable text).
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

## Adding an agent

`AGENTS` is the registry in every environment, including previews.

`trending_issues` is the template:

1. Register it in `AGENTS` under its name. Every reader and gate that dispatches
   or reads the agent's runs queries `AgentRun` rows by that `agentName` (see
   `communityIssueRead.service.ts` and
   `communityIssueDispatch.service.ts`). A gate left elsewhere is a
   duplicate-dispatch bug: it sees no runs and lets the type run again.
2. The prompt is the agent's instruction with our runtime: input in the first
   message, our tools, `submitOutput` instead of a file and validator. Input and
   output schemas live beside the agent; leave out fields gp-api knows (the run
   id) and add them in `onArtifact`.
3. `onArtifact` saves the validated output where the product reads it.
4. The dispatcher keeps the test-user and test-mode check in
   `isDispatchAllowedForOrg`; `AgentsService.run` does not make it.
5. Add a pairwise eval suite. See
   [Writing agent evals](../../../../docs/agent-evals.md).
6. If the agent's product row is the only place a run's outcome is read, the
   product's own read path settles it from the run table: `onArtifact` marks the
   row `completed`, and only a definition that declares `onFailure` flips it on a
   failed run — one that does not, or whose hook does not touch the row, leaves it
   `queued` forever and nothing would ever retry it. `self_research`'s
   `reconciledSelfRow` is that read path (`selfResearch.service.ts`), for an agent
   whose row its `onArtifact` owns but no `onFailure` does. Settle it from
   the run the row is _bound to_, and remember `supersede` starts a successor
   under a new id. Use `onSuperseded`
   if the row needs to follow the replacement: it rebinds the exact row before
   the successor can publish, without inferring which run replaced it.
   Settle only on the status set AFTER the persist: an
   `AgentRun` is `completed` after `onArtifact` returns, so a read that settled on
   the row's own write would open the product's gate on a pass with no findings.
7. **Bind the run and the product row in one transaction.**
   `run()` creates the `AgentRun` and queues its job on the `tx` it is given, so
   a dispatch and a separate bind leave a window in which a worker persists an
   artifact for a row that does not name its run yet — and a persist that then
   falls back to the organization picks the wrong row. `selfResearch.service.ts`'s
   `dispatchRun`, which binds the row inside `AgentsService.run`'s transaction, is
   the pattern.
8. Keep the prompt to one conversation with no subagent fan-out. Work
   categories in sequence, as `self_research` does.
   See [the run shape decision](../../../../docs/adr/2026-11-14-background-agent-is-one-conversation-no-stages.md).

## How a run works

- `run()` validates the input and, in one transaction, creates the
  `AgentRun` (`agentName`, `organizationSlug`, status `queued`, `manifest`
  and its `shapeHash`, `input`) with the input as its first `AgentMessage`
  row, then sends the job to `agentRun`, capped at 50 concurrent runs
  both per task and fleet-wide.
- The worker loads the run's messages and calls the loop (120-minute
  attempts, five attempts). Every message the loop writes is one `AgentMessage` row, in
  order: the assistant message (its text and tool calls) and, when tools ran,
  the tool message holding their results. Only assistant rows carry the model
  and its four token counts, because only they are a model call.
- Every string in a stored row, the input, the artifact and the run's error
  has U+0000 and lone UTF-16 surrogates replaced with U+FFFD before the write.
  Postgres refuses the first and Prisma the second, search snippets and
  fetched text can carry both, and the retry would fetch the same text and
  fail again.
- A retry loads those rows and calls the loop again. Only completed steps are
  saved; a step in flight is redone. A saved accepted submit goes straight to
  artifact publication without a model call.
- A deploy aborts the job's signal with `JobShutdownError`: the loop stops
  after its current step and the job is requeued without spending an attempt,
  unless the step submitted the output and the run can finish. pg-boss's
  timeout aborts model and tool calls at once. An expired attempt can still
  checkpoint a step the SDK already finished, but does not start publication.
- Shape: `shapeHash` hashes the agent's declared input and output schemas and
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
  input. Errors thrown by the worker surface in the queues' dead-letter and
  backed-up alerts; there is no separate output-failure metric.
- No cost is stored. Tokens live on the assistant rows and Grafana Agent
  Observability prices the calls; later analysis prices the stored tokens.

## Inference

Background agents on ECS use the same Claude IDs via
[Bedrock's US system profiles](../llm/README.md#inference-transports).
A settled artifact goes straight to publication without resolving a model.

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
Grafana Agent Observability's OTLP path. Only the model calls carry the
provider and model used for [usage and cost](../llm/README.md#agent-observability);
the enclosing run span is not another generation. Prompt and reply text are
never recorded.

A model call that fails on a run with private people tools is the one failure
the loop replaces, with `Model generation failed`, because the provider's own
text can echo the prompt. It reports the failure on an `agent model call failed`
line with the run id, the agent and the model (`modelCallFailure` in
`aiSdkLoop.ts`): the provider error's name and HTTP status always, and its
message and cause only for a 401, 403 or 404, the refusals whose text names the
fix and carries no prompt content. Every other error type — a validation error
quoting the bad value, a parse error quoting the stream — is logged by type and
status alone, as the chat path in `llm.service.ts` does. It hands over those
fields rather than the error object, which carries the request body.
Everything else is thrown as the provider threw it and reaches the queue's
dead-letter log intact.

## Tests

`agents.service.test.ts` is the pattern: register a test agent in `AGENTS`
for the file (and delete it after), `vi.spyOn(agentModels, 'resolveAgentModel')` to
return a `MockLanguageModelV3`, call `AgentsService.run`, then
`service.jobs.settle()` and assert on the rows.
`agents.service.shutdown.test.ts` stops a stand-in gp-api task mid-run to
prove a deploy stops the run after its current step.

## Reading a run from staff tooling

`admin/background-agent-runs` (`src/admin/backgroundAgentRuns`, `M2MOnly`) is
the admin surface for these runs, and gp-admin's pages are its consumers.
`GET /v1/admin/background-agent-runs` lists runs newest first, filtered by
`agentName`, `status`, `organizationSlug`, `createdAfter` and `createdBefore`,
paginated with `limit`/`offset`; duration is derived from
`startedAt`/`finishedAt` at read time. `GET /v1/admin/background-agent-runs/:runId`
returns the run plus its `AgentMessage` rows in `index` order, each with its
`parts` and, on assistant rows, the model and its four token counts. The one
write here is a retry, and only where a product route already owns that
dispatch: gp-admin's "Agent Run" detail page retries a failed `compliance_setup`
run through the campaign-scoped
`POST /v1/campaigns/tcr-compliance/admin/:campaignId/agent-runs/:runId/retry`,
gated on `write_agent_runs`. Nothing else is retried from staff tooling,
because re-running an agent from here would bypass the dispatcher's gates. The
surface uses the contracts in `backgroundAgentRuns/`.

## The judge's run routes

The [Universal Judge](../../../../docs/agent-evals.md) holds a base URL and a
signed-in user. It starts and polls background runs through these routes:

```
POST /v1/agents/:name/runs   { input }  -> { runId }
GET  /v1/agents/runs/:runId             -> { status, artifact, error }
```

- **Non-prod only.** Both use `isDevOnlyRouteEnabled`, the same gate as the
  community-issues seed.
- **The caller must belong to the org the input names.** Owner or membership,
  resolved the way `UseOrganizationGuard` resolves it; anyone else gets that
  guard's 404.
- **`POST` starts a gp-api run.** It calls `AgentsService.run` with
  `allowTestUser: true` so the judge's test user can run it.
- **`GET` returns the run's own artifact.** It reads the JSON from `AgentRun`.
- **`compliance_setup`** can be started by test users for an organization they
  own. Its pairwise suite uses a synthetic campaign per arm and the existing
  Vercel and Peerly mocks in dev and previews.
- **Suite input keys are snake_case.** The route maps them to gp-api
  camelCase input and fills `today` when the definition requires it.
- **Nothing here reads a run's messages.** The judge grades the artifact; a
  transcript would be a second read route.
