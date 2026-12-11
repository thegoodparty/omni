---
title: Deployed gp-api runs the same Claude models on Bedrock US system profiles
status: superseded
decided_by: [swain]
date: 2026-12-07
code: ['#4325']
scope:
  - packages/gp-api/src/llm/services/inferenceModels.ts
  - packages/gp-api/src/agents/agentModels.ts
  - packages/gp-api/src/caseScout/services/caseScoutModel.service.ts
  - packages/gp-api/deploy/index.ts
supersedes: []
superseded_by: 2026-12-08-pr-previews-use-the-dev-fireworks-key.md
---

# Deployed gp-api runs the same Claude models on Bedrock US system profiles

## Decision

Use SigV4 ECS task-role credentials and native Claude `InvokeModel` and
`InvokeModelWithResponseStream` from Oregon. Use AWS-owned US system profile
IDs directly for the existing Claude models in dev, prod and preview; keep
the same model chains and never fall back to another provider. Use the AI SDK
provider registry for model references. Preview, dev, and prod share the
same model-agnostic invocation-only grant. The preview role also has the Ops
boundary and creates no profiles. Fireworks is
an explicit hosted-model reference with one key per non-preview deployment,
not a route for Claude.

## Context

The three exact foundation models require inference profiles and the AWS-owned
US system profiles already cover them. Using those IDs avoids per-stack profile
resources and deployment-time profile mapping. It preserves the native Claude
Messages surface. The stack still needs active account entitlement and the
preview boundary from [Ops #650](https://github.com/thegoodparty/ops/pull/650).
The same release train tests dev before production. Continue to use the AI
SDK's native spans and existing Grafana export; no new processor or metrics.

## Alternatives rejected

- Application inference profiles and per-request control-plane validation:
  extra resources and permissions are not needed to bind an AWS-owned profile
  to its model.
- A separate preview transport or Anthropic fallback: either could hide a
  Bedrock regression from application verification.
- Generic Converse or Fireworks Nexus: not the chosen native Claude
  Messages transport.
