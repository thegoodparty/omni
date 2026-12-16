---
title: The results outcome reads stored answers and a stored paraphrase, and the synthesis event names each answer group
status: active
decided_by: [agent]
date: 2026-12-15
code: ['#4558']
scope:
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/priorities/services/priorityQuestionParaphrase.service.ts
  - packages/gp-api/src/constituentFeedback/services/feedbackSynthesisIngest.service.ts
  - packages/contracts/src/constituentFeedback/FeedbackSynthesis.schema.ts
  - packages/gp-ai/serve/v1_pipeline/pipeline/sqs_publisher.py
supersedes: []
superseded_by:
---

# The results outcome reads stored answers and a stored paraphrase, and the synthesis event names each answer group

## Decision

The feedback synthesis event carries each issue's `answer`, the option its
group holds when gp-ai grouped a choice question by answer (null for a
cluster built by embedding). gp-api stores it on `FeedbackTheme.answer` and
the results route splits respondents by it. Every answer group is published
whatever its size or rank; clusters built by embedding fill what is left of
the top N, over the respondent floor, as before.

A send's question is paraphrased once by a model and stored on
`Outreach.questionParaphrase`, written by the answer coding pass (its hooks
and its 10-minute sweep) the first time it has a question. The results route
never calls a model or the warehouse for the page top.

## Context

`docs/adr/2026-12-15-choice-questions-group-themes-by-answer.md` kept the
answer inside the pipeline, since nothing outside used it. The page top now
needs each option's share. The publisher kept the top 3 groups over a floor
of 2 respondents, which would drop a small minority option and report the
majority as 100%.

## Alternatives rejected

- **Split by gp-api's own yes/no coding.** It has no labels for options like
  "Keep current provider" or "Switch providers".
- **Match theme titles to options.** Titles are prose and change with the
  prompt.
- **Paraphrase on read, or in its own job.** A read would wait on a model;
  a new job duplicates the coding pass, which already visits every priority
  send with its question.

## Revisit if

Sends gain a structured option list, which would name the options without
the pipeline.
