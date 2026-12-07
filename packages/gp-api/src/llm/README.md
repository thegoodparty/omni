# `src/llm/`

Centralized LLM call surface. `services/inferenceModels.ts` supplies the
Anthropic model used by chat, one-offs, background agents and Case Scout.
Their routes, model lists, fallbacks and Anthropic options are unchanged by
default. Bedrock product validation is off until an explicit dev opt-in.
Its eligible calls use the same Claude IDs over the native AWS transport.

- **Non-streaming** (`chatCompletion`, `jsonCompletion`, `toolCompletion`) use
  `generateText` / `generateObject` from the `ai` SDK.
- **Streaming** (`streamChatCompletion`) uses `streamText`. For turns with
  private people tools, either the supplied abort signal or an HTTP disconnect
  cancels the stream and its people reads. Cancellation is not a tool error;
  real private tool failures still surface only as a generic error.

## Provider validation

`resolveInferenceModel(ref, { workload })` is for explicit, off-by-default
validation only. `AI_INFERENCE_VALIDATION_ENABLED=true` permits Bedrock in dev
or local development, never in prod or preview. Nothing changes providers on
failure. Workload is `background`, `chat`, `one-off`, or `case-scout`.

| Ref | Oregon source system profile |
| --- | --- |
| `bedrock:claude-sonnet-4-6` | `us.anthropic.claude-sonnet-4-6` |
| `bedrock:claude-sonnet-5-5` | `us.anthropic.claude-sonnet-5-5` |
| `bedrock:claude-opus-4-7` | `us.anthropic.claude-opus-4-7` |

`BEDROCK_INFERENCE_PROFILE_ARNS` is a non-secret JSON map keyed by
`<workload>:<canonical-model-id>` (for example,
`background:claude-sonnet-4-6`) to distinct `us-west-2` application profile
ARNs. Before creating a model, `GetInferenceProfile` verifies the exact ARN,
active application profile name (`gp-api-dev-<workload>-<canonical-model-id>`),
and the three exact foundation model ARNs (`us-east-1`, `us-east-2`, `us-west-2`).
A swapped ARN cannot silently serve or bill as another workload or model.

The pinned AI SDK's `@ai-sdk/amazon-bedrock/anthropic` adapter uses Claude
Messages payloads on `InvokeModel` / `InvokeModelWithResponseStream`, not
Converse. It signs with AWS credentials (the ECS task role in dev); it does not
use a bearer key. The URL gets the opaque ARN; application data keeps the
canonical Claude ID and Grafana gets the verified Bedrock foundation model ID.
The opaque ID also hides model-specific SDK capability and limit checks.
Bedrock preserves the direct SDK's sampling rules and effective output cap;
if that cap exceeds the documented AWS limit, the call is rejected rather
than silently reduced. JSON requires an explicit native schema format. Opus
4.7 JSON is allowed only for Case Scout's explicit `outputFormat` mode.
A wire test does not establish live model capability.

`BEDROCK_PRODUCT_VALIDATION_TARGETS` is a separate dev-only list of
`<workload>:<model-id>` strings. All original IDs in a one-off or interactive
chat chain must be opted in, preserving their order. One-offs with attachments
(including 10DLC scanned-PDF validation) or Opus JSON stay on direct Anthropic.
The five scoped chats share the same resolver after Brave search registration;
unscoped calls and turns with private people tools stay on direct Anthropic.
Chat and one-offs do not send the legacy user-ID header to Bedrock. A selected
Bedrock transport never falls back to direct Anthropic. Only profile lookup
and synchronous setup can advance the chat model chain; once the SDK owns the
stream, its existing retries, errors, and cancellation stay inside that stream.

Fireworks uses its native serverless `/chat/completions` endpoint for explicit
validation in dev or local development. `fireworks:<model-id>` must exactly
match `FIREWORKS_VALIDATION_MODEL` and name an approved hosted
`accounts/fireworks/models/...` open model. There is no selected model. A
single `FIREWORKS_API_KEY` per deployment is injected in dev and prod (never
preview); production inference is not enabled. No Nexus, Claude or automatic
selection.

## Provider billing

Grafana usage and cost are estimates, not a billing ledger. The dev profiles
are [tagged for Bedrock billed cost](https://docs.aws.amazon.com/bedrock/latest/userguide/cost-mgmt-application-inference-profiles.html);
activate the tags before relying on Cost Explorer or CUR. Fireworks sends
[`Fireworks-Annotations`](https://docs.fireworks.ai/accounts/exporting-usage-and-costs#usage-annotations-team--project--environment)
for usage attribution. Its [billed USD report](https://docs.fireworks.ai/api-reference/query-usage-costs)
groups by API key, not annotations. With one key per deployment, rated USD
is deployment-level; annotations split usage, not USD, by workload. Billing
credentials do not belong in gp-api.

## Before any cutover

Start with a separately approved synthetic dev `background:claude-sonnet-4-6`
validation: exact model, tool and output parity, cache accounting, abort/replay,
privacy and billed attribution. Validate Sonnet 5.5 separately before moving
meeting briefing, including private people tool approval. The chat transport
builds on Brave search (#4322), but all five chat scopes still omit an output
cap. The direct SDK's Sonnet 4.6 default is 128,000 tokens; the
[AWS model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-sonnet-4-6.html)
currently lists 64K. Don't opt in those chats or uncapped Sonnet 4.6 one-offs
while the limits differ. Offline chat parity runs use an explicit smaller cap;
they verify the client-tool loop, PDF upload bytes, text-document citation,
SSE, and replay, not actual AWS document acceptance, OCR, or citation output.
Validate both page citations from text-bearing PDFs and text-document citations,
prompt/cache behavior, and search safety and refusal on the exact US profiles
with synthetic inputs before considering a cutover. Image-only PDFs exercise
vision, not [citations](https://platform.claude.com/docs/en/build-with-claude/citations).
Private people tools remain ineligible.

Case Scout uses only `case-scout:claude-opus-4-7`. The current
[AWS Opus 4.7 card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-opus-4-7.html)
lists structured outputs on `bedrock-runtime`, and AWS documents
[`output_config.format` on InvokeModel](https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-structured-outputs.html).
The pinned adapter's automatic mode still excludes known Opus 4.7 IDs;
explicit `outputFormat` emits the same schema as the direct Anthropic scoring
call, without a JSON tool. Before enabling, prove that the actual dev account's
Opus 4.7 US application profile accepts this exact schema and both cache
breakpoints, returns usage that reconciles with Bedrock US Geo list rates, and
is approved to process the workload's transcripts. A mock or model card is not
account evidence. No CI/eval, Gemini, Python or Anthropic-secret changes belong
to this setup.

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

`services/inferenceSpans.ts` prepares the AI SDK's existing provider-call spans
for [Grafana Agent Observability OTLP ingestion](https://grafana.com/docs/grafana-cloud/observe-and-act/agent-observability/get-started/opentelemetry/).
Only those model calls represent generations. SDK aggregate spans and the
background run wrapper are kept for tracing, not priced as another generation.
The existing chat and background instrumentation retains its agent name and
conversation ID, including the `briefing_annotation` scope. One-offs and Case
Scout opt in under the bounded `one-off` and `case-scout` names; explicit
background validation without a run uses `background`. An unscoped chat stays
in Tempo. There are no new conversation IDs, counters, or dashboards.

The request model is the exact Claude ID for `anthropic`, the native foundation
model ID (`anthropic.claude-…`, never a profile ARN) for `aws.bedrock`, and the
approved `accounts/fireworks/models/…` ID for `fireworks`. The AI SDK's model
attribute keeps the canonical application ID. Only known Bedrock aliases for
the requested model are mapped to its native ID; distinct reported response
models are not relabeled to the request. Deployment stays on the resource as
`service.name=gp-api` and `deployment.environment.name=dev|prod` on those stacks.
Spans carry inclusive input/output totals, with cache read and creation as
subsets of input. They use only reported usage: Fireworks does not expose a
cache creation bucket and omitted Fireworks fields are not recorded as zeros.
Keep `recordInputs` and `recordOutputs` off, also in validation runners. SDK
request headers, provider metadata and exception text are removed before export.

### Validate in Grafana before cutover

After an approved synthetic dev run, compare the provider response and the
local span receipt to **Agent Observability → Conversations** (one generation
per model call or step, no message bodies) and
[**Analytics → Usage & cost**](https://grafana.com/docs/grafana-cloud/observe-and-act/agent-observability/observe-and-troubleshoot/dashboards/).
Confirm the window, Provider / Model / Agent breakdowns, input/output and cache
buckets, environment attribution, and non-duplicated request counts. A Tempo
span or local exporter test alone does not establish that the Usage & cost
view receives or prices it. If native views or dimensions are unavailable on
the stack, record that coverage gap before proceeding.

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
