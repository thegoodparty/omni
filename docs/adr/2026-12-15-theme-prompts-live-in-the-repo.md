---
title: The pipeline's theme prompts live in the repo, not in hosted Braintrust
status: active
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4554']
scope:
  - packages/gp-ai/serve/hierarchical_discovery/stages/cluster_analyzer.py
  - packages/gp-ai/shared/braintrust.py
  - packages/gp-ai/serve/v1_pipeline/models/events.py
  - packages/gp-api/src/queue/queue.types.ts
  - packages/contracts/src/constituentFeedback/FeedbackSynthesis.schema.ts
supersedes: []
superseded_by:
---

# The pipeline's theme prompts live in the repo, not in hosted Braintrust

## Decision

The prompts that name and summarize the polls and issue-feedback themes are
constants in `cluster_analyzer.py`. The pipeline does not fetch them from
Braintrust, which it keeps for tracing only. A prompt change is a reviewed PR
with tests that assert the rules the prompt carries. With no hosted prompt
there is nothing to fall back from, so `promptSource` and
`promptFallbackReason` leave the completion events, the contract, gp-api's
schemas and its fallback alert.

## Context

A prod QA pass found themes that added reasons people never gave and themes
that mixed opposite answers. The prompt that produced them was the hosted
one, which no PR had reviewed. The in-repo text was only a fallback that the
code comment asked people to keep in sync by hand, and fixes made to it
(#4547) never reached prod.

## Alternatives rejected

- **Keep the hosted prompt and sync it by hand.** That is the drift that let
  the QA failures ship.
- **Keep the event fields with a new `repo` value.** It would be a constant
  that tells a reader nothing, and gp-ai and gp-api deploy in parallel, so a
  new enum value could reach gp-api before gp-api accepts it.

## Revisit if

Non-engineers need to edit these prompts without a PR. Then a hosted prompt
needs a review gate and an eval before it serves prod.
