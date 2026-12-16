# `src/llm/`

The shared resolver in `services/inferenceModels.ts` supplies the same Claude
models to background agents, the five chat scopes, one-offs and Case Scout.
Deployed gp-api (preview, dev and prod) calls Bedrock; local runs and direct
local evals still use Anthropic. No deployed call falls back to another
provider. Python keeps its own client.

- **Non-streaming** (`chatCompletion`, `jsonCompletion`, `toolCompletion`) use
  `generateText` / `generateObject` from the `ai` SDK.
- **Streaming** (`streamChatCompletion`) uses `streamText`. For turns with
  private people tools, either the supplied abort signal or an HTTP disconnect
  cancels the stream and its people reads. Cancellation is not a tool error;
  real private tool failures still surface only as a generic error.

## Web-grounded research

`services/webGroundedCompletion.service.ts` is the one research call that is
web-grounded without provider-side browsing and without a model of ours in the
loop. `research(prompt)` calls AWS's **Web Answer** connector through an
AgentCore Gateway (`services/webAnswerTransport.ts`): the connector runs
several searches, reads the pages and writes a cited answer, so there is no
Brave key, no agent run and no tool budget to hold. `WEB_RESEARCH_MODEL`
(`bedrock.anthropic.claude-sonnet-5-5`) is still what the callers' second,
schema-validated step runs on.

The contract is `{ text, sourceUrls, citations }`. A citation carries the
`url` and its `label` (the connector's domain, or the host when it gives
none). `sourceUrls` is built from the `citations` list only, deduped and
restricted to absolute http(s) URLs: the answer text carries `[[1](url)]`
markers a model can type, so a URL that appears only in the markdown is never
a source. Every block of `structuredContent.answer` is read.

It is public-only: the system prompt forbids private data in the question and
requires anything that comes back to be treated as data. It fails (502) rather
than answering from nothing on an unset `AGENTCORE_WEB_ANSWER_GATEWAY_URL`, a
gateway that exposes no `…___WebAnswer` tool, a tool error, an unreadable
`structuredContent`, a blank answer, a transport failure, or a cancellation.
No raw answer is logged or stored: the log lines carry the reason and the
gateway's HTTP status only.

`readCitedPages(urls)` exists because a citation is a URL, not a page anyone
read, and a caller that wants to verify a contact detail or a quote has to see
the page. It reads up to 27 cited URLs (nine outlets with three contact fields
each), six at a time, through `fetchPage`'s `readPage`/`AgentWebService` — the
same SSRF-checked public reader the background agents use — under a 60-second
total and 15-second per-page budget. It returns each readable URL (requested
and final) to the text it returned, plus the URLs it did not read. A caller
must treat an unread URL as "no evidence", never as a pass. Nothing is
persisted.

## Inference transports

The AI SDK's native Claude adapter uses `InvokeModel` and
`InvokeModelWithResponseStream` on `bedrock-runtime` in Oregon, signed by the
ECS task role. No bearer token or per-call metadata lookup. Calls use the
AWS-owned US profiles rather than bare model IDs, which AWS exposes only via
an inference profile. gp-api creates no application profiles.

[`modelCatalog.ts`](modelCatalog.ts) is the supported model list. Callers use
provider-qualified IDs and TypeScript checks them against the catalog. Config
strings are checked at runtime. In an existing local `.env`, use catalog IDs
for `AI_MODELS` and `AI_FALLBACK_MODEL`, not bare Claude IDs.
`bedrock.anthropic.claude-sonnet-4-6` uses `us.anthropic.claude-sonnet-4-6`
on deployed gp-api and `claude-sonnet-4-6` on local Anthropic. `LlmService`
uses a 64,000-token Bedrock output budget when a caller supplies none.
Structured calls use native
[`output_config.format`](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-structured-outputs.html)
(including strict Opus 4.7), not a JSON tool. PDF uploads still use native
vision and chat citations are still persisted for replay. A streaming failure
is not grounds to restart a turn on another model. Scoped queries, no-cache
behavior and private-tool receipts remain unchanged. No user-ID header is
sent to Bedrock.

Fireworks is selected explicitly as `fireworks.deepseek-v4p1-flash-1017`.
The resolver sends `accounts/fireworks/models/deepseek-v4p1-flash-1017`
on the wire, using the deployment’s
`FIREWORKS_API_KEY`. No product fallback points there. A fallback chain
cannot mix providers, and sensitive chat scopes use only Bedrock catalog
models (direct Anthropic locally). Fireworks reports billed costs by deployment
key and model. Bedrock system profiles do not separate billed costs by gp-api
workload or environment.

## Prompt caching

Anthropic caches nothing unless the request asks for it.
`streamChatCompletion` asks with a top-level `cacheControl`, which caches up to
the last block and moves forward as the conversation grows. Each tool step and
each follow-up turn within 5 minutes reads the earlier prompt at a tenth of the
input price.

- It only hits when everything before the new content is byte-identical. A
  system prompt that changes between turns (the page line, live data, the date
  line at midnight) costs that turn a full cache write. Keep per-turn content
  stable or at the end.
- The non-streaming calls do not cache. They rarely repeat a prompt, so they
  would pay the 1.25x write premium and never read it back. A caller that
  reuses a large, fixed system prompt across many calls should add an explicit
  breakpoint on that block instead.
- `LlmStreamUsage.inputTokens` includes cache reads and writes; the split is
  in `cacheReadTokens` and `cacheWriteTokens`. Anything that prices
  `inputTokens` at the full input rate (`agent_message.input_tokens`,
  `ordinanceCost.util.ts`) now reports an upper bound.

Message and tool types (`LlmMessage`, `LlmFunctionTool`, `LlmToolChoice`) are local
DTOs defined in `src/llm/types/llmMessages.types.ts`.

## Agent Observability

The pinned AI SDK emits provider-call spans via the existing
[Grafana OTLP path](https://grafana.com/docs/grafana-cloud/observe-and-act/agent-observability/get-started/opentelemetry/).
Keep run and tool spans for context, not as extra generations. Deployed Claude
spans report the US profile ID in the request, the returned Claude ID in the
response, and input/output totals plus the SDK cache-read and cache-write
attributes. The SDK also sends `ai.telemetry.metadata.catalogModelId` with
the provider-qualified catalog ID. Keep the wire IDs on the standard
request/response model attributes for pricing. Keep `recordInputs` and
`recordOutputs` off. No additional
processor, exporter, model metrics or dashboard.

### Verify in dev before production

Use the release train's dev gate. On dev, check one streaming and one
non-streaming call in **Agent Observability → Conversations** and
[**Analytics → Usage & cost**](https://grafana.com/docs/grafana-cloud/observe-and-act/agent-observability/observe-and-troubleshoot/dashboards/).
Confirm exactly one priced generation per model call, no prompt or response
content, correct provider and model labels, and the expected token totals
and cache split. Confirm acceptance and replay for attachments and tools,
vision for scanned 10DLC filings, and strict Opus JSON with both cache points.
Mocked wire tests and ACTIVE model metadata are not evidence of account
entitlement, actual responses, or correct pricing in Grafana.

Check whether the observed provider/model pair has the right default catalog
price. For a missing model or different rate, an authorized operator can use
[Grafana native model rates](https://grafana.com/docs/grafana-cloud/observe-and-act/agent-observability/configure/model-prices/)
(`gcx agento11y model-rates list` and `create`). Use the exact pair displayed
in Analytics and the provider's USD per million input, output, cache read and
cache write rates as applicable; also check per-request fees and long-context
tiers. A rate replaces all catalog token prices for the pair and only applies
prospectively. Verify with a new generation after configuration. By-label
filters outside Provider / Model / Agent can show list-price estimates instead.
A missing rate, dropped span, failed or aborted call without usage, or missing
cache split is incomplete coverage, not zero cost. Reconcile against vendor
billing, including charges not exposed as model-token usage. No sampling changes
are needed to make a local span exportable.

Use this module when you need an LLM call. Don't add new direct `ai` SDK or
`@ai-sdk/anthropic` imports outside `src/llm/services/`.
