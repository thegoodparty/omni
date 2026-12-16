---
title: gp-ai drops Braintrust; LLM calls are traced by nothing
status: active
decided_by: [bryclevgp]
date: 2026-12-16
code: ['#4606']
scope:
  - packages/gp-ai/shared/**
  - packages/gp-ai/serve/hierarchical_discovery/**
  - packages/gp-ai/infrastructure/modules/serve-analyze-fargate/**
supersedes: []
superseded_by:
---

# gp-ai drops Braintrust; LLM calls are traced by nothing

## Decision

The `shared/braintrust.py` client, the `trace_name` argument on both Gemini
clients, the `BRAINTRUST_API_KEY` entry on serve-analyze and the `braintrust`
package are deleted. Nothing replaces them: the synthesis pipeline's LLM calls
are logged by their own `shared.logger` lines and token counters, and no trace
is shipped anywhere.

The account is cancelled once this lands. `BRAINTRUST_API_KEY` stays in
`AI_SECRETS_DEV`/`AI_SECRETS_PROD` until gp-ai-projects, the only other
consumer, gives it up.

## Context

Braintrust's two jobs in gp-ai were hosted theme prompts and tracing. #4554
moved both theme prompts into `cluster_analyzer.py` (ADR
2026-12-15-theme-prompts-live-in-the-repo.md), leaving tracing only. Nobody
read those traces, and gp-api had already removed its side of the integration
in #4449 after ADR 2026-11-13-agent-traces-in-grafana-agent-observability.md
ruled that a trace vendor whose traces nobody read is not worth keeping.

With the key absent the client was already a no-op, so this changes no
behaviour that prod was getting.

## Alternatives rejected

- **Re-point tracing at Grafana Agent Observability / Tempo.** A second
  tracing path to build and maintain for a pipeline whose failures are
  already alarmed through the swarm alert forwarder and the dead-letter
  queue. Nothing asked to read LLM spans for this pipeline.

## Revisit if

Someone needs per-call LLM traces for the synthesis pipeline. Then it goes
through OTel to Grafana like the rest of the stack, not a new vendor.
