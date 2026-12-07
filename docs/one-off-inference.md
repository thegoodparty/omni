# One-off inference migration

Inventory verified against tracked Omni code at `74c59371e5`. Deployment evidence
here means a registered route/job, workflow, or tracked release target, not a
claim about traffic, effective flags, or resources observed in AWS. The list
excludes background CAP agents and interactive chat turns (the provider work
for those is separate), external repositories, speech/OCR transport, and
analytics/observability SDKs that do not themselves perform inference.

## What changed from the December 5 plan

- No inference entrypoint found in tracked `gp-webapp`, `gp-admin`, or
  `candidate-sites`: their AI UI calls or displays API results. Evals run in
  gp-api/judge, not the frontends.
- `LlmService` already uses the AI SDK. At the audit SHA it has **26 one-off call
  expressions**: 22 JSON, three text, one forced tool; 24 on product paths
  (including invisible compliance/coding), one local/dev synthesis option, and
  one unreachable election lookup. Counts are source sites, not requests; loops
  and retries can make several requests. Case scout's three calls are separate.
- There are four deployed TS Gemini callers but only **three** use search. The
  four make seven call expressions (three search, four schema); Campaign Story
  explicitly rewrites only supplied text. The separate priority-rating eval
  repeats that product's two Gemini stages.
- The Serve synthesis runtime imports `serve/hierarchical_discovery` at runtime,
  including its GPU-free local clustering and Google embeddings. DDHQ matching
  is a separate deployed gp-ai Gemini workload with another embedding corpus.
  Alert Filter is deployed internal traffic, not a local-only script. Runbook
  judges, release summary, and CI pairwise model calls also use direct Anthropic.
- At the audit SHA no tracked `bedrock:InvokeModel*` permission or Fireworks
  client was found. `packages/gp-api/deploy/index.ts` has Bedrock **AgentCore
  Browser** actions, not model inference permissions. This is repository
  evidence, not a check of shared/externally managed IAM roles.

## Deployed product: gp-api

Paths below are relative to `packages/gp-api/src/`. All `LlmService` rows here
used direct Anthropic at the audit SHA. Default `AI_MODELS` is `claude-sonnet-4-6`
(`deploy/index.ts`, `.env.test`, `.env.example`); the optional `AI_FALLBACK_MODEL`
is appended to the default chain. Explicit `models` override that chain.
`chatCompletion` uses `generateText`; `jsonCompletion` uses `generateObject`
with a Zod schema. Unless noted, no one-off row uses a web tool, citation
stream, or provider prompt cache. Preserve the ordered model chain, timeout,
retry/permanent-failure policy and each caller's fallback; don't replace them
with the AI SDK's defaults. The native web search in five chat handlers and
`streamChatCompletion` cache/citation hooks are streaming behavior, not reasons
to postpone non-streaming callers. Shared adapter method and fallback tests are
in `llm/services/llm.service.test.ts` and must stay green across the cutover.

| Exact one-off caller | Runtime entry/use and behavior to preserve | Next provider/model and regression coverage |
| --- | --- | --- |
| `emailOutreach/services/outreachEmailGeneration.service.ts` (`draftForCampaign` / `draftForOffice` → `generate`) | Win/Serve email `POST draft`; typed rendered content, same subject/body/blocks limits, post-validation and failure handling. | Bedrock Sonnet 4.6; `emailOutreach/tests/outreachEmailCompose.test.ts`. |
| `outreach/services/outreachSmsGeneration.service.ts` (draft and improve) | Win/Serve `POST sms/draft`; typed copy, protected spans retained during improvement; retry/keep text when guard can't accept a rewrite. | Bedrock Sonnet 4.6; `outreach/services/outreachSmsGeneration.service.test.ts`, `outreach/util/smsProtectedImprove.util.test.ts`. |
| `outreach/services/outreachDoorKnockingGeneration.service.ts` (draft bullets and improve) | Win/Serve `POST door-knocking/draft`; `BulletsSchema`/`ImproveSchema`, normalize/cap the result and preserve effort question. | Bedrock Sonnet 4.6; check both route contracts and draft/improve length and failure fixtures. |
| `outreach/services/outreachPhoneBankingGeneration.service.ts` (draft) | Win/Serve `POST phone-banking/draft`; `DraftSchema`, preserve script length and the exact community input ask; provider failure remains retryable to caller. | Bedrock Sonnet 4.6; `outreach/services/outreachPhoneBankingGeneration.service.test.ts`. |
| `outreach/services/outreachRobocallGeneration.service.ts` (`generateDraft`, `improve`) | `POST robocall/draft`; Zod draft, trim and protect mandatory text, bounded improve attempts; compliance is a separate call. | Bedrock Sonnet 4.6; test draft cap, protected segments, and failures at `outreach/outreachRobocall.controller.ts`. |
| `outreach/services/outreachServePollDraft.service.ts` (`generateQuestion`) | Serve `POST poll/draft`; Zod question/choices, same rules, limits and provider error. | Bedrock Sonnet 4.6; cover route schema and error path before flip. |
| `outreach/services/outreachSocialGeneration.service.ts` (draft, assets) | Win/Serve `POST social/draft`, `POST social/generate`; drafts and generated asset contract validated separately; model/schema failure is 502 rather than storing bad assets. | Bedrock Sonnet 4.6; `outreach/tests/outreachSocial.test.ts`, `outreachServeSocial.test.ts` in same dir. |
| `polls/services/pollBiasAnalysis.service.ts` (`analyzePollText`) | `POST polls/analyze-bias`; explicit Sonnet 4.6, Braintrust prompt fallback, JSON validity/offset conversion and capped retries; don't silently replace failed grading with earlier model output. | Bedrock Sonnet 4.6; `polls/services/pollBiasAnalysis.service.test.ts`. |
| `topIssues/topIssues.service.ts` (`getByLocation`) | `GET top-issues/by-location`; comma-split speculative text, no search, errors return `[]`. Requests both `temperature: 0.5` and `topP: 0.1`. | Bedrock Sonnet 4.6 first (text-only wiring check), if the adapter can translate its sampling options without losing behavior; `topIssues/topIssues.controller.test.ts` plus forced provider failure. Optional open-weight eval later. |
| `constituentFeedback/services/constituentFeedbackExtraction.service.ts` (`extract`) | Memo capture/offline advance and text reply paths; Zod issues, nullable failure keeps the transcript, caller trims/assigns statuses. | Bedrock Sonnet 4.6; `constituentFeedback/constituentFeedbackExtraction.test.ts`, `constituentFeedback/tests/constituentFeedback.routes.test.ts`. Treat transcripts as private. |
| `constituentFeedback/services/feedbackThemeIssueMatch.service.ts` (`matchRun`) | Post-ingest, nonblocking; JSON of short ID matches, timeout/no retries; rejects unknown refs/out-of-membership, fallback report uses memo membership. | Bedrock Sonnet 4.6 first; `constituentFeedback/tests/feedbackSynthesis.routes.test.ts`. Possible open-weight classification evaluation only with approved inputs. |
| `meetings/services/meetingBriefings.service.ts` (`generateAgendaHook`) | `trackAgendaPickedUp`; one text teaser from briefing material after the briefing, not its agent. Preserve best-effort event behavior. | Bedrock Sonnet 4.6; `meetings/services/meetingBriefing.native.test.ts`, `meetingBriefings.service.test.ts` in same dir; assert hook failure does not block briefing. |
| `ordinances/services/ordinanceDraftRevision.service.ts`, `ordinances/services/ordinanceQualityReport.service.ts` (`revise`, `generate`) | Quality loop/report routes plus pg-boss; revision pins Sonnet 4.6, report default Sonnet 4.6 → Opus 4.7 (callers can override). JSON, abort, output guard and usage/model retained for cost. | Bedrock Claude with same chain only once both profiles/rates and structured behavior are approved; `ordinances/services/ordinance{DraftRevision,QualityReport,QualityLoop}.service.test.ts`, `ordinances/tests/ordinanceQualityLoop.jobs.test.ts`. |
| `campaignIdeology/services/campaignIdeology.service.ts` (`bucketForCampaign` → `classify`) | Candidate recommendations; explicit Sonnet 4.6, Zod classification, input hash/persisted result, `NoObjectGeneratedError` special abstention, ordinary failure returns null. | Bedrock Sonnet 4.6; `campaignIdeology/services/campaignIdeology.service.test.ts`. Open-weight only after bias, abstention, drift and data approval. |
| `priorities/services/priorityAnswerCoding.service.ts` (`codeOutreach` → `classify`) | Product answer coding via sweep and memo write hooks; batched Zod answer/IDs, filtered assignments and model recorded; memo/answer stands if coding fails. | Bedrock Sonnet 4.6; `priorities/priorityAnswerCoding.test.ts`, `priorities/services/priorityAnswerCoding.service.test.ts`. |
| `campaigns/tcrCompliance/services/cvPreSubmissionValidation.service.ts` (`validate`, including scanned-PDF branch) | Real 10DLC submission/validation; fetches filing URL itself, extracts text or attaches bounded PDF. No model search; preserve schema, deterministic checks and unreadable/provider-error semantics. | Bedrock Sonnet 4.6 after native PDF + structured request compatibility, not a generic Fireworks candidate; `campaigns/tcrCompliance/services/cvPreSubmissionValidation.service.test.ts`. |
| `outreach/services/robocallCompliance.service.ts` (`checkRecording` → `runVerdict`) | Recording checks during product setup; transcription then structured checks (deterministic phone check can override a false), with fail-closed handling. No web tools. | Bedrock Sonnet 4.6 after parity; `outreach/services/robocallCompliance.service.test.ts`. |
| `ai/util/areaCodeFromZip.util.ts` (`getAreaCodeFromZip`) | Outreach numbers/robocall geography; S3 result cache then JSON-like text completion with null fallback. Old comments name OpenAI; actual provider is the Anthropic `LlmService`. | Prefer vetted deterministic ZIP mapping as an approved replacement; otherwise Bedrock Sonnet 4.6 unchanged. `ai/util/areaCodeFromZip.util.test.ts`, `outreach/util/robocallAreaCode.util.test.ts`. |

### Gemini calls

`vendors/google/services/gemini.service.ts` calls `GoogleGenAI.models.generateContent`
with `gemini-3.5-flash` in every deployed caller (adapter default is
`gemini-3-flash-preview`). Search calls return text, query strings and the first
candidate's grounding URLs; the product handoff to schema stages uses search
**text**, not a citation stream or grounding chunks as a trusted allowlist.
Structured calls send `responseJsonSchema` and validate JSON with Zod. No
provider fallback/caching; adapter maps upstream and malformed results to 502.

| Exact caller | Entry and evidence/fallback | Next model/provider and tests |
| --- | --- | --- |
| `campaignStory/services/campaignStoryRewrite.service.ts` (`rewrite`) | `campaignStory/campaignStory.controller.ts` `POST rewrite`; schema-only, no search. Failed provider/schema call rolls back its rewrite quota and rethrows. | First ungrounded Gemini candidate: keep Flash 3.5 while validating AI SDK Google transport, or evaluate Fireworks `gpt-oss-120b` against Flash on sanitized drafts (voice/no invented facts); no model change without passing. `campaignStory/campaignStory.routes.test.ts`, `campaignStory/services/campaignStoryRewrite.service.test.ts`. |
| `communityIssues/services/communityIssueStarter.service.ts` (`seed` → `generate`) | Onboarding dispatch seeds an empty list; Google search → schema; stores facts/source URLs, discards sourceless results, fails soft while full research runs. Single-flight and only fills an empty list. | Keep Google grounding until approved external search+fetch/evidence contract. Then evaluate Bedrock Sonnet 4.6 synthesis with the same source requirements; `communityIssues/communityIssueStarter.test.ts`. |
| `onboarding/services/localNews.service.ts` (`getLocalNews` → search/schema) | `GET onboarding/local-news`; ground local outlets and contacts, then parse structured outlets; jurisdiction-scoped DB cache/claim prevents repeat calls; pending/degraded behavior and expiry are part of UX. | Same grounding gate, then evaluate Bedrock Sonnet 4.6; compare geographic relevance, reachability and exact citation/contact evidence. `onboarding/onboardingLocalNews.controller.test.ts`, `onboarding/services/localNews.service.test.ts`. |
| `priorities/services/priorityFocusRating.service.ts` (`rateForOnboarding` → `generate`) | `communityIssues/services/communityIssueDispatch.service.ts` onboarding hook; Google search → Zod; preserve `local_sources` vs `estimate`, cited URLs, issue IDs, and no overwrite of an existing fact. No ungrounded retry on provider failure. | Same grounding gate, then evaluate Bedrock Sonnet 4.6; `priorities/priorityFocusRating.test.ts`, synthetic `priorities/priority_focus_rating.eval.ts`. |

For same-provider AI SDK Google conversion, explicitly test provider-native
Google Search, returned source/queries mapping, safety/error semantics, and
JSON schema (including nullable/optional fields). Do not combine search and
schema calls. Replacing grounding is a separate behavior decision: use Brave
search + bounded public fetch only once fixtures show quoted/source-backed facts
and equivalent no-source behavior, with privacy-safe queries and forged-link
fixtures. Never swap in model memory or concatenate unchecked citations. The
Brave integration used by background agents is evidence that a search service
exists, not evidence that these outputs have parity.

## Retained gp-ai (relative to `packages/gp-ai/`)

| Deploy evidence and exact inference entrypoints | Current contract and migration boundary |
| --- | --- |
| **Product feedback/polls synthesis.** gp-api `constituentFeedback/services/pipelineSynthesisEngine.ts` writes S3 input; `infrastructure/modules/serve-analyze-fargate/lambda-trigger/index.ts` starts the pipeline; `serve/v1_pipeline/Dockerfile` → `entrypoint.sh` → `scripts/run_pipeline.py` → `pipeline/orchestrator.py` and `adapters/clustering_adapter.py`. `serve/hierarchical_discovery/stages/ai_message_processor.py`, `cluster_analyzer.py`, and `embedding_generator.py` are live imports, not just old CLI files. `cluster_analyzer.py` also calls `stages/cluster_merger.py` for merge grouping. `serve/v1_pipeline/stages/llm_cluster_recommender.py` is optional. | `shared/llm_gemini_3.py` Google `gemini-3-flash-preview` structured Pydantic atomization/cluster analysis/quotes/actions/merge grouping; optional top clusters config can choose `gemini-3-pro-preview`. `shared/llm_gemini.py` provides `gemini-embedding-001`. No Google Search on these calls; keep quote/member provenance, prompt fallback, retry/backoff and partial/failure behavior, S3/SQS envelopes. `serve/v1_pipeline/tests/test_cluster_analyzer_theme_prompt.py`, `test_events.py`, `test_sqs_publisher.py`, `shared/tests/test_llm_gemini_3.py`. Evaluate a bounded generation stage (e.g. top-cluster ranking) on Fireworks `gpt-oss-120b`, with a quality baseline; not an embedding swap. |
| **Internal DDHQ/HubSpot matching.** `infrastructure/modules/ddhq-matcher-fargate/lambda-trigger/lambda_handler.py` → `hubspot_ddhq_match/deployment/Dockerfile`/`entrypoint.sh` → `hubspot_ddhq_match/run_pipeline.py` → `generate_cleaned_embeddings.py`, `parallel_production_matcher.py:_validate_with_llm`, `enrich_runoffs.py`. | `gemini-embedding-001` for vector similarity; `Gemini3Client`, `gemini-3-flash-preview` (text parsed for JSON). No Google Search; prompt template cache/fallback, bounded/quota retries, unresolved results and date/state/runoff fallback matter. Test known matches/no-match, malformed JSON and quota exhaustion with mocks; no provider-specific matcher suite found in the tracked default gp-ai test set. Fireworks `gpt-oss-120b` candidate for validation only after accuracy/data review. Do not mix old/new embeddings: reindex both sides/corpora and compare retrieval before moving embeddings. |
| **Internal Alert Filter (prod Terraform).** `infrastructure/environments/prod/alert-filter/main.tf` → `alert_filter/lambda/handler.py` → `alert_filter/classifier.py:classify_alert`/`_call_anthropic`. | Direct Anthropic `claude-haiku-4-5-20251001`, forced `route_alert` tool, no search or prompt cache; missing/bad response produces degraded classification, not a false suppression. Test `alert_filter/tests/test_classifier.py`, `test_handler.py`, `test_packaging.py`. Move to equivalent Bedrock Haiku only after ops approves capability/role and severity/degraded-mode parity; no unvalidated Fireworks substitution. |

These are non-agent Python workloads, not CAP cutover stragglers. The JS AI SDK
cannot be imported by Python. Prefer a Python Bedrock/Fireworks client inside
the existing service to retire direct providers without changing its boundary;
if AI SDK everywhere is a hard requirement, put a small typed Node worker in
the same deployment first or explicitly approve a service split. A gp-api
inference endpoint changes latency, data residence, secrets/IAM and blast
radius. Neither approach is implemented here. Keep Python adapters and their
secrets until all retained callers and embedding jobs have moved.

## Staff, CI, local and unproven deployment

| Status | Exact caller / current behavior | Disposition |
| --- | --- | --- |
| Deployed internal | `packages/gp-api/src/caseScout/services/caseScoutModel.service.ts` (`scoreTranscript`, `draftCase`, `secondRead`); `caseScoutNightly` / `caseScoutScoreSession` / `caseScoutDraft`, dev+prod gated. Three AI SDK `generateText` calls to direct `claude-opus-4-7`. Scoring uses native `outputFormat` with no tool fallback, two ephemeral cache blocks and Zod; draft and PII second read are text, no search. Zero SDK retries, caller retry/degraded rules; `util/measuredCost.util.ts` uses Anthropic-specific cache rates for the spend cap. | Resolve Anthropic through the shared seam first. Do not switch provider until approved Opus profile, native JSON/no tool fallback, cache metering and pricing, privacy gates and text/eval parity. `caseScout/services/caseScoutModel.service.test.ts`, `caseScout/tests/caseScout.jobs.test.ts`, `caseScout{Gate,Deidentifier}.eval.ts` beside the module. |
| Scheduled / internal | `.github/workflows/release-summary.yml` → `packages/runbooks/scripts/python/post_release_summary.py:main` → Anthropic `claude-opus-5` prose over committed release records, no search/cache; non-model fallback. `.github/workflows/analytics-governance.yml` runs `instrumentation_gaps.py` and analytics health (which invokes `digest_triage.py`); the optional runbook `choice_judge.py` and gaps use `llm_judge.py:judge_batch`, and digest triage has its own forced tool call (defaults `claude-sonnet-5`). No search/citations; bounded schema/tool validation; degrade to unjudged/rule-based results instead of pretending judgment succeeded. | Resolve and verify actual Bedrock model availability plus workflow OIDC/roles separately; keep rubrics/forced tools/parser policy. `packages/runbooks/scripts/python/test_llm_judge.py`, `test_instrumentation_gaps.py`, `test_digest_triage.py`. Not a gp-api API-key cleanup prerequisite, but a direct Anthropic retirement prerequisite. |
| CI eval and local | `packages/judge/src/{grade,judgeModel,model}.ts`: AI SDK Zod `generateObject`, `JUDGE_MODEL` in `judge-{eval,case-stability,guard}.yml` pins `anthropic/claude-sonnet-5-5`; uncached judgment, no search, verdict parsing and fatal provider errors stop run. `packages/gp-api/src/chats/general/ordinance-flow/evals/coldJudge.ts` pins each seat (Haiku 4.5, Sonnet 4.6, Opus 4.7) via `LlmService`. | Freeze judge during provider A/B; migrate judge in a separate repeatability/guard change. `packages/judge/src/pairwise.test.ts`, `expectedResult.test.ts`, `stop.test.ts`; ordinance `coldJudge.test.ts`. Avoid substituting a different judge implicitly. |
| Local/dev option | `packages/gp-api/src/constituentFeedback/services/mockSynthesisEngine.ts` (`modelGroups`): optional real Sonnet 4.6 JSON request or explicit canned grouping; fallback canned on failure. Default synthesis engine is pipeline. | Retain canned mode for offline/no live calls; possible first synthetic Fireworks structured-output eval. Regression: `constituentFeedback/tests/synthesisEngineSelection.test.ts`, `feedbackSynthesis.routes.test.ts` beside it. |
| No tracked entrypoint at base | `packages/gp-api/src/elections/services/races.service.ts:getRaceDetails` was the only caller of `extractLocationAi`, a forced Anthropic tool with no search; no call to `getRaceDetails` anywhere in tracked code. `packages/gp-api/scripts/robocall-free-offer-invites.ts` imports `GeminiModule` but does not itself call inference. | Remove the unreachable inference path, not migrate it. Existing `elections/services/races.service.test.ts` exercises live ZIP, ID and position/date reads. |
| Runnable legacy/offline, deployment not established | `packages/gp-ai/ai_generated_campaign_plan/api/api_wrapper.py:generate_campaign_plan_json` / `generate_campaign_plan_background` → `orchestrator.py`, `sections/{two_strategic_landscape_electoral_goals,three_campaign_timeline,five_know_your_community,six_voter_contact_plan}.py`, `task_system/{task_orchestrator,structured_task_extractor}.py` (Gemini via `shared/llm_gemini.py`, default `gemini-2.5-flash`; `five_know_your_community.py` calls Google Search, task extraction is structured); `bronze_data/deployment/lambda_function.py:lambda_handler` direct REST `gemini-2.5-flash` + `gemini-embedding-001` and its manual `deploy.sh`; its `batch_process/{preprocessing,parallel_unmatched_user_matcher}.py`; `hubspot_ddhq_match/google_sheets_matcher/{parallel_production_matcher,generate_embeddings}.py` (structured Flash 2.5 and Google embeddings); `stitch_golden_data/prod_gold_data/vector_store_generator.py` (Gemini embeddings). | No tracked release target found for these entrypoints. Confirm external/manual usage with owners before removal; if retained, audit provider/grounding, vector compatibility and fallback independently. The presence of deployment script/README alone is not evidence of production traffic. |
| Standalone research/eval | `packages/gp-ai/serve/analyze_texts/stages/stage_{2_filter,3_atomizer,4_classifier,5_synthesizer,6_hierarchical_reanalysis}.py`, `serve/classify/{batch_processor,smart_classifier}.py` and `serve/hierarchical_discovery/utils/single_message_analyzer.py` use Gemini text/structured/embeddings but were not traced from the v1 entrypoint. `packages/gp-ai/llm_deployment/{benchmark,pod}.py` are RunPod/vLLM bench/management scripts (`benchmark.py:single_request` uses OpenAI-compatible HTTP, no product search/citations), not a runtime gateway. Its offline tests are in `llm_deployment/tests/`. `.claude/skills/claude-design-read/scripts/fetch_design.py` is a Design MCP read, not an LLM generation. | Keep out of deployment migration; retire or migrate only with owner confirmation. Do not infer the whole `serve/hierarchical_discovery` directory is unused from the status of its standalone CLI. |

## Order and gates

1. The standalone slice removes the unreachable `RacesService.getRaceDetails`
   path and its LLM injection, prompts and test mocks. Live ZIP, BallotReady ID
   and position/date methods are unchanged. Shared `LlmService` and its
   `toolCompletion` API are untouched; the forced-tool method has no remaining
   product caller and can be simplified by its owner separately.
2. Integrate case scout on the provider foundation stack: in
   `caseScout/services/caseScoutModel.service.ts`, remove `createAnthropic`,
   import `resolveInferenceModel` from `@/llm/services/inferenceModels`, and
   have `model()` return
   `resolveInferenceModel({ provider: 'anthropic', modelId: SCORING_MODEL }).model`.
   This resolves the same Opus through the shared boundary, not through
   Bedrock yet. Verify all three requests still use the resolved model, scoring
   has native `outputFormat` and two cache blocks, no request permits tools or
   SDK retries, failures preserve parse/second-read policy, and the job's spend
   meter counts answered-but-unparseable replies. The standalone slice adds
   native-JSON, no-tool and no-SDK-retry assertions to the existing model suite;
   use those and the job suite with fakes on the composed stack. Keep the typed
   resolver and deploy policy on the foundation stack.
3. Move plain `LlmService` text and schema cohorts to **Bedrock Claude** one at a
   time (top issues or text teaser first, then draft composers). Read the actual
   supported inference profile IDs; configure region/data boundary and task IAM
   through the foundation. Verify serialization of files, schema and usage,
   structured-output validation, sampling combinations (`temperature` / `topP`),
   token caps, retry/cancellation, refusal and telemetry without input/output
   logging. Audit the existing `X-User-Id` request header before forwarding it
   to a new provider; verify opt-in and data scope rather than assuming header
   parity. Preserve fallback order within the
   approved provider boundary. Compliance, ordinance, case scout and streaming
   are higher-risk follow-ups; don't flip global `AI_MODELS` to migrate one caller.
4. Validate ungrounded Campaign Story rewrite separately; a Fireworks open-weight
   model is an evaluation arm, never a Claude alias. Before any real input, get
   explicit agreement on endpoint/residency, DPA/retention/ZDR, allowed data and
   cost. Pin candidate `accounts/fireworks/models/gpt-oss-120b` only if available,
   and compare no-invention, schema validity and quality; first fixtures synthetic.
   Grounded Gemini stays until the search/source acceptance above is met.
5. Change retained gp-ai generation and embeddings independently, then staff
   and CI judges under their own role/contract owners. Keep independent rollback
   per cohort. Only after last references, enabled jobs and workflow consumers
   are checked should the direct API-key and dependency entries be removed.

Static audit queries: bounded `git grep -nE` on tracked TS/TSX/Python/scripts for
provider constructors, model endpoints, SDK generation/embedding methods and
`LlmService`/`GeminiService` call expressions. The second pass traced the exact
routes, jobs, Docker entrypoints, Terraform modules, and workflow references
above. No external/control-plane probes, model requests or customer data used.
