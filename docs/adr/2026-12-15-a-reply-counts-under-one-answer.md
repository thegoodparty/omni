---
title: A reply to a choice question counts under one answer at most, and replies that lean to none share one group
status: active
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4561']
scope:
  - packages/gp-ai/serve/hierarchical_discovery/stages/ai_message_processor.py
  - packages/gp-ai/serve/hierarchical_discovery/stages/hierarchical_cluster_engine.py
supersedes: []
superseded_by:
---

# A reply to a choice question counts under one answer at most, and replies that lean to none share one group

## Decision

Extends `2026-12-15-choice-questions-group-themes-by-answer.md`. A choice
question gets exactly one theme per answer:

- A reply is filed under the one answer it leans to. A conditional reply
  ("cheaper is fine, but if it means worse service, stay") counts under the
  side it leans to, never under both. Statements may still be read one by
  one inside the pipeline, but who counts under an answer comes from one
  answer per reply.
- A reply that leans to no answer (a question back, no opinion, "it
  depends", an even split) goes to one no-clear-answer group per question.
  It never forms a second theme for an answer.

## Context

Prod QA on a stay-or-switch question found one keep theme, two switch
themes, and conditional replies counted under both. #4558's results split
reads the stored theme answers by person, so a reply in two answer groups
skews each option's share.

## Alternatives rejected

- **Count a mixed reply under both answers.** The split then adds up to
  more people than answered.
- **Leave unanswered replies to embedding clustering.** That is what made
  the second switch theme.
