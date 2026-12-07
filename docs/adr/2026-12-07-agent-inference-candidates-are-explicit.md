---
title: Stage alternate inference providers without changing the Claude model or route
status: active
decided_by: [agent]
date: 2026-12-07
code: []
scope:
  - packages/gp-api/src/agents/agentModels.ts
  - packages/gp-api/src/caseScout/services/caseScoutModel.service.ts
  - packages/gp-api/src/llm/services/inferenceModels.ts
  - packages/gp-api/deploy/index.ts
supersedes: []
superseded_by:
---

# Stage alternate inference providers without changing the Claude model or route

## Decision

Keep all deployed AI SDK workloads on their existing direct Anthropic models
by default while staging Bedrock as their same-model replacement. Validation
is explicit, off by default and limited to dev or local development. Resolve each Bedrock
workload/model pair through its own tagged US application inference profile;
verify the AWS profile metadata before invocation. Use AWS task-role credentials
and the Claude-native `InvokeModel` transport. Keep canonical IDs and token
usage in application observability and reconcile billed spend via the profiles.

Fireworks is a separate native open-model provider. Its adapter accepts only
an explicitly approved hosted model and has no assigned model. Use one normal
secret per deployment and none in previews. Do not use it as a substitute
transport for Claude.

## Context

An opaque profile ARN alone cannot prove which model or workload it bills for.
The native Claude transport keeps the Messages payload and cache controls and
supports streaming; the independent chat Brave search change and Bedrock
citations validation are prerequisites for chat. It does not establish the
strict JSON, caching and measured-spend behavior required by Case Scout.

## Alternatives rejected

- **Global routing or failover.** It can silently change the model, processor,
  behavior or attribution. Keep provider selection explicit and workload-scoped.
- **Generic Bedrock Converse.** The pinned SDK cannot infer the Claude family
  from an application profile ARN. It also changes the Claude-native wire format.
- **Fireworks Nexus for Claude.** A BYOK or subscription bridge is not native
  Fireworks inference and does not replace direct Anthropic credentials.

## Revisit if

An approved synthetic dev run proves parity for the exact workload and model.
Chat and Case Scout each have additional [cutover gates](../../packages/gp-api/src/llm/README.md#before-any-cutover).
