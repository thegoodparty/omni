---
title: gp-api one-off generation uses the AI SDK and Brave for public web research
status: active
decided_by: [swain]
date: 2026-12-09
code: ['#4419']
scope:
  - packages/gp-api/src/llm/**
  - packages/gp-api/src/campaignStory/**
  - packages/gp-api/src/communityIssues/**
  - packages/gp-api/src/onboarding/**
  - packages/gp-api/src/priorities/**
  - packages/gp-api/deploy/gp-api-secret-keys.ts
supersedes: []
superseded_by:
---

# gp-api one-off generation uses the AI SDK and Brave for public web research

## Decision

Campaign Story rewrite, Community Issues starter, onboarding Local News, and
Priority Focus Rating use Claude Sonnet 5.5 through the gp-api AI SDK model
resolver. Deployed calls use Bedrock. The three research flows use the same
Brave tool as background agents. Campaign Story rewrite does not search.

Keep the web research step separate from the schema-validated output step.
Reuse the existing public page reader for evidence. Do not equate a failed
search with a search that found no evidence: Focus Rating can estimate in the
latter case under the existing welcome-card decision.

## Context

Using the shared resolver and search tool lets gp-api stop receiving a
separate model provider credential. It keeps search independent of the model
provider and brings these four flows under the same model catalog and
inference telemetry as other gp-api generation.

## Alternatives rejected

- Keep a dedicated provider for grounded generation. That would keep a second
  inference integration and credential in gp-api.
- Use the new model provider's built-in search. That would couple research to
  the model and bypass the Brave tool already in use.
