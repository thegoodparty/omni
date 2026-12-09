---
title: PR previews use the dev Fireworks key
status: superseded
decided_by: [swain]
date: 2026-12-08
code: ['#4372']
scope:
  - packages/gp-api/src/llm/services/inferenceModels.ts
  - packages/gp-api/src/agents/agentModels.ts
  - packages/gp-api/src/caseScout/services/caseScoutModel.service.ts
  - packages/gp-api/deploy/index.ts
  - packages/gp-api/deploy/gp-api-secret-keys.ts
supersedes:
  - 2026-12-07-gp-api-claude-uses-bedrock-us-system-profiles.md
superseded_by: 2026-12-08-gp-api-model-catalog-owns-bedrock-agreements.md
---

# PR previews use the dev Fireworks key

## Decision

Inject `FIREWORKS_API_KEY` from `GP_API_DEV` into gp-api PR previews, the
same way previews get their other dev secrets. Prod keeps its own key.
Fireworks models are explicitly selected; Fireworks is not a route or fallback
for Claude.

The Bedrock decision otherwise stands: deployed Claude uses native
`InvokeModel` and `InvokeModelWithResponseStream` in Oregon, signed by the ECS
task role, with AWS-owned US system profiles. The three environments share
the invocation-only grant, previews keep their Ops permissions boundary, and
gp-api does not create profiles or fall back across providers.

## Context

Universal Judge runs the candidate on the PR preview against the current dev
build. A PR that changes an agent to Fireworks needs its preview to make real
model calls or the judge cannot compare outputs.

## Alternatives rejected

- Exclude Fireworks from previews: blocks the normal PR eval path.
- Issue a separate preview credential: adds a separate key and rotation where
  the existing dev secret is already the preview source. The tradeoff is
  shared Fireworks spend and quota for dev and previews.
