---
title: The gp-api model catalog declares supported models and their Bedrock agreements
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4381']
scope:
  - packages/gp-api/src/llm/**
  - packages/gp-api/src/agents/defineAgent.ts
  - packages/gp-api/deploy/index.ts
  - packages/gp-api/deploy/gp-api-secret-keys.ts
  - packages/gp-api/deploy/components/bedrock-model-agreements.ts
supersedes:
  - 2026-12-08-pr-previews-use-the-dev-fireworks-key.md
superseded_by:
---

# The gp-api model catalog declares supported models and their Bedrock agreements

## Decision

Declare inference model IDs once in `modelCatalog.ts`. Callers use the
provider-qualified IDs such as `bedrock.anthropic.claude-sonnet-4-6`.
TypeScript infers allowed IDs, and the resolver
rejects IDs outside the catalog. Bedrock Claude uses `us.` plus the
foundation ID and the native Messages API from Oregon, signed by the
invoke-only ECS task role. Local Claude uses the direct Anthropic ID.

Fireworks uses an explicit catalog path, not a Claude fallback. Previews
use the dev Fireworks key; prod keeps its own. Sensitive chat scopes and
agents with private people tools stay on Claude. Generation spans also
report the catalog ID without replacing the provider IDs used for pricing.

Dev Pulumi checks the account-wide Bedrock agreements. It references active
agreements without taking ownership because AWS does not return an offer token
for import. Missing agreements use native `aws.bedrockfoundation.ModelAgreement`
resources, which wait for `AVAILABLE` before updating dev ECS. The same account
serves dev and prod, and the normal release train cannot promote without dev.
Preview and prod do not accept terms.
Removing a model does not revoke its agreement. Break-glass promotion
must use a revision whose agreements already exist.

## Context

AWS accepted requests during first-use setup before denying model calls
from gp-api's invoke-only role. Dev checks had not exercised every model
used by prod, including background briefings and Case Scout.

## Alternatives rejected

- Maintain a separate infrastructure model list or generate model aliases:
  the deploy and callers can import the catalog directly.
- Accept terms from every stack or the runtime: the account needs one
  owner, and application tasks do not need purchasing permissions.
