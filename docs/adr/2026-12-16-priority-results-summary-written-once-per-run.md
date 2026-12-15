---
title: A priority run's summary and headline phrase are written once by a job and stored on the run
status: active
decided_by: [agent]
date: 2026-12-16
code: ['#4576']
scope:
  - packages/gp-api/src/priorities/services/priorityResultsSummary.service.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/constituentFeedback/services/feedbackSynthesisIngest.service.ts
  - packages/gp-api/prisma/schema/feedbackSynthesis.prisma
supersedes: []
superseded_by:
---

# A priority run's summary and headline phrase are written once by a job and stored on the run

## Decision

The results page's summary and the words that turn its headline into a
sentence ("71% want to keep the current waste provider") come from one
model call per pooled priority run, made by the `priorityResultsSummary`
pg-boss job and stored on `FeedbackSynthesisRun` (`resultSummary`,
`topAnswerLabel`, `topAnswerPhrase`). The ingest queues it when a priority
run's themes land, and a view queues it, keyed by run, when the latest run
has none. The route adds the counts and the percent itself, so the model
never states a number, and uses the phrase only while the answer that leads
is the one it was written for.

## Context

The page top was a bare answer label ("Stay") and the official asked for a
factual sentence and a short summary of what people said. The themes change
only when a run completes, and the route never calls a model on a read
(`docs/adr/2026-12-15-priority-results-outcome-from-stored-answers.md`).

## Alternatives rejected

- **Call the model on the read.** The page would wait on it every view.
- **Write it inside the ingest.** The queue consumer awaits the ingest, so
  a model call would hold up every message behind it, and a failure would
  have no retry.
- **Template the sentence from the label.** Labels like "Keep current
  provider" or "STAY" do not read as a sentence after a percent.
- **Columns on the priority.** The text belongs to the themes it describes,
  and a new run would leave a stale one in place.

## Revisit if

The synthesis pipeline starts returning a summary of its own.
