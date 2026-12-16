---
title: Replies to a choice question are grouped by their answer before any clustering
status: active
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4554']
scope:
  - packages/gp-ai/serve/hierarchical_discovery/stages/ai_message_processor.py
  - packages/gp-ai/serve/hierarchical_discovery/stages/hierarchical_cluster_engine.py
  - packages/gp-ai/serve/hierarchical_discovery/stages/cluster_merger.py
  - packages/gp-ai/serve/hierarchical_discovery/orchestrator.py
supersedes: []
superseded_by:
---

# Replies to a choice question are grouped by their answer before any clustering

## Decision

When a reply's question offers a fixed set of answers (yes or no, one of up
to 6 named options), the pipeline files each statement under the answer it
gives and makes one group per question and answer. Only statements that give
no listed answer are clustered by embedding, and only they size K. The
merger never merges an answer group. Open-ended questions cluster as before.

The choice set comes from the question text: one model call per distinct
question. The answer for each statement comes from the per-reply call the
processor already makes, so the cost is one call per question, not per reply.
Nothing crosses a service boundary, so no contract changes.

## Context

Prod QA on a two-choice question found a theme for one answer that held
replies giving the other, because a bare "keep" and a bare "change",
rewritten against the same question, embed close together. A prompt can
only describe a mixed cluster; it cannot move a reply out of it. gp-api sends
the question as free text (a text send's message), with no option list.

## Alternatives rejected

- **Prompt rules only.** They stop a summary from claiming the minority
  agrees, but the theme's count and members still mix answers.
- **Options from gp-api.** No send stores structured options; adding them
  means changing every send flow, and replies to old sends would still lack them.
- **Detect choices from the replies.** Short replies are noisy; the question
  states the choices directly.
- **Cluster again inside each answer.** Optimal K has a floor of several
  clusters, which would split one answer into near-identical themes. Reasons
  within an answer surface in its summary ("some mention ...").

## Revisit if

Sends gain a structured option list, which would replace the detection call.
