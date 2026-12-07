---
title: Interactive chat searches the public web only through Brave
status: active
decided_by: [swain]
date: 2026-12-07
code: ['#4322']
scope:
  - packages/gp-api/src/chats/**
supersedes: []
superseded_by:
---

# Interactive chat searches the public web only through Brave

## Decision

All five interactive chat scopes use Brave as an application tool. Only the
model's public search terms and result options go to Brave, never attached
files, chat history, or people data. The tool is absent when `BRAVE_API_KEY`
is unset. The inference provider, model order, and document citations are
independent of this choice.

Each ordinance step has at most one search tool. Current law keeps
`brave_search` so it can find a chapter and hand its URL to `fetch_url`; the
other steps keep `web_search`. No stored tool ID or output is rewritten.

## Context

The existing ordinance search returns source URLs the model can cite or read,
rather than provider-specific opaque results. This applies the same public
search boundary to all interactive scopes without changing the separate
background-agent search decision.

## Alternatives rejected

- **Keep Anthropic native search:** it couples public research to the inference
  provider and returns provider-specific results.
- **Keep both:** current-law research should have one way to find fetchable
  source URLs, not two tools that compete for the same job.
