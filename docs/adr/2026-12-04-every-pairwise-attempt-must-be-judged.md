---
title: Every pairwise attempt must be judged
status: superseded
decided_by: [swain]
date: 2026-12-04
code: ['#4290']
scope:
  - packages/judge/src/pairwise.ts
  - packages/judge/src/stats.ts
  - packages/judge/src/stop.ts
  - packages/judge/src/reporter.ts
  - packages/judge/src/guard/**
supersedes: ['2026-12-02-a-judge-run-that-cannot-judge-stops-the-invocation.md']
superseded_by: 2026-12-17-the-pairwise-grader-is-one-holistic-verdict.md
---

# Every pairwise attempt must be judged

## Decision

A pairwise suite fails as **CAN'T JUDGE** when any pair in the first pass or
re-check lacks a judgment after any retries. This includes a missing or unusable
arm output and a grading failure in either output order. A graded tie counts as
a judgment. The report keeps the evidence from judged pairs and names each
missed pair's case, attempt, side and error. Confirmed changes in other cases
remain evidence, not a quality verdict for an incomplete suite.

A partial first pass is not re-checked. A partial case fails its suite but
allows other cases and suites to run. Keep the existing invocation-wide stops:
a first pass with no judged pairs, or a grader that cannot load its provider
key or gets a 401/403. Already-dispatched work finishes. The stop reason uses
fixed text in the report and travels through `JUDGE_STOP_FILE` to queued suite
files. A confirmed regression does not stop the invocation.

## Context

A suite could previously pass despite missing some comparisons. The missing
pair may be the one that changes the verdict, so the suite must not claim the
candidate improved or stayed the same without it.

## Alternatives rejected

- **Allow a partial verdict.** It can hide a regression on the missed pair.
- **Stop the whole invocation on one miss.** That would discard useful evidence
  from the remaining cases without showing that the failure affects them too.
