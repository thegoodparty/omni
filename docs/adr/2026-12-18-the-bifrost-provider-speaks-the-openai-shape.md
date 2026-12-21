---
title: The Bifrost provider speaks the OpenAI shape and waits out rollovers
status: active
decided_by: [swain]
date: 2026-12-18
code: []
scope:
  - packages/bifrost/**
supersedes: []
superseded_by:
---

# The Bifrost provider speaks the OpenAI shape and waits out rollovers

## Decision

`@goodparty_org/bifrost` reaches the gateway over its OpenAI-compatible
`/v1/chat/completions` endpoint, and wraps the provider's fetch to wait out the
gateway's deploy window. A `503` or a connection-level failure probes the
gateway's open `/health` route and retries, for up to four minutes. Every other
status is thrown on its first attempt.

## Context

Bifrost OSS is a single node, and a deploy replaces its task behind the load
balancer, which answers `503` for about three minutes. Blocking flows (evals,
internal agents) should wait that out rather than fail. The gateway also serves
`/anthropic/v1/messages`, but that endpoint carries one provider's native shape.

## Alternatives rejected

- **The Anthropic shape.** Works only for Anthropic's wire format; the OpenAI
  shape routes Bedrock and Fireworks alike, so any allowed model is reachable.
- **Retrying inference on a timer.** Spends a request per attempt and retries
  into a load balancer with no healthy target; `/health` is unauthenticated and
  goes green exactly when inference works again.
- **Retrying every error.** A 401/403 needs a re-minted key and a 402 an
  exhausted budget; waiting hides both.

## Revisit if

Bifrost Enterprise (multi-node HA) lands, or the gateway grows a native
AI SDK provider.
