---
title: gp-api owns the historical artifact buckets through protected imports
status: active
decided_by: [agent]
date: 2026-12-07
code: ['#4333']
scope:
  - packages/gp-api/deploy/components/agent-artifacts-bucket.ts
  - packages/gp-api/deploy/scripts/agent-artifacts-adoption.jq
  - packages/gp-api/deploy/scripts/deploy-with-artifact-adoption.sh
  - .github/workflows/release.yml
supersedes: []
---

# gp-api owns the historical artifact buckets through protected imports

## Decision

Each gp-api stack imports its existing artifact bucket and four S3 controls by
physical name with deletion protection. The artifact provider is pinned
separately so it can model the live SSE-C block without migrating gp-api's
other resources. The normal dev-to-prod train applies a checked saved plan,
with direct writes to either bucket denied for the gp-api release sessions.
Preview stacks only reference the dev bucket, and the gp-api reader role is
unchanged.

## Context

The staff archive keeps S3 references to historical artifact objects. These
must survive the change in infrastructure ownership, along with their access
and retention settings. Terraform no longer manages those bucket resources.

## Alternatives rejected

- Recreate or copy the buckets. The original names and object pointers must
  keep working, and adoption must not write data or configuration.
- Use the default AWS provider or upgrade it stack-wide. The old provider
  cannot model the live SSE-C block; a stack-wide upgrade reaches unrelated
  resources.
- Rely on `protect` or a preview alone. Protection stops deletion, not
  updates; a preview does not constrain direct AWS writes from the apply.
