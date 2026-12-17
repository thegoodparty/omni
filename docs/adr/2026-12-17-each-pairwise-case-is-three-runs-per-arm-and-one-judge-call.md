---
title: Each pairwise case is three runs per arm and one judge call
status: active
decided_by: [swain]
date: 2026-12-17
code: []
scope:
  - packages/judge/src/**
supersedes:
  - 2026-12-17-the-pairwise-grader-is-one-holistic-verdict.md
superseded_by:
---

# Each pairwise case is three runs per arm and one judge call

## Decision

Every pairwise case runs the agent three times on the base arm and three times
on the candidate arm (six runs, in parallel). One judge call per case then reads
the two groups: the prompt presents Group A with its three outputs and Group B
with its three outputs, labelled Run 1 to Run 3 within each group, and the
schema stays `{ preference: 'A' | 'B' | 'same', reason }`. The judge never
learns which group is the candidate; the runner alternates which arm is Group A
across cases (first case base as A, second candidate as A), so position bias is
not systematic. Web search stays on, on `ANTHROPIC_API_KEY`. The judge model is
hardcoded in `src/general-grader.ts` (`JUDGE_MODEL = anthropic('claude-sonnet-5-5')`);
there is no `JUDGE_MODEL` env var, no provider map and no Bedrock path.

A case verdict is its one judgment: a preference for the base is **WORSE**,
for the candidate **BETTER**, and `same` **NO DIFFERENCE FOUND**. Suite
aggregation: any case WORSE makes the suite WORSE; otherwise any case BETTER
makes it BETTER; else NO DIFFERENCE FOUND. Any arm run missing (fewer than
three outputs for an arm) or a grader call that still fails after its retries
leaves the case unjudged, and any unjudged case makes the suite **CAN'T JUDGE**
(the rule of
[ADR 2026-12-04](2026-12-04-every-pairwise-attempt-must-be-judged.md), now per
case). VOID stays as it was.

There are no re-checks, no confirm-in-2-of-3 and no repeat-attempts rule: the
per-attempt tally, `CONFIRMING_ATTEMPTS`, `ATTEMPTS_PER_PASS` (as a pass rule),
`REPEAT_ATTEMPTS`, `MAX_RECHECKS`, `readRecheckedCase`, `CaseRecheck` and the
pass 1 / pass 2 runner are deleted, along with the recheck replay test and its
noise-audit fixture.

## Context

The merged pairwise runtime (#4642) judged each attempt as its own graded pair
and then pooled attempts: a case needed two of three attempts to prefer the base
and then a second pass of three more runs to confirm a regression, with a cap of
four re-checks a suite. That spent 6 to 12 agent runs and 3 to 6 judge calls per
case and made the verdict depend on an aggregation rule over noisy single-output
comparisons. Swain's design: give the judge all three runs of each arm at once
and let one judgment weigh them, which is closer to what the grader is good at
(reading a behavior that recurs) and cheaper in judge calls. The confirm-in-two-
of-three and re-check rules (2026-11-30, 2026-12-07) and the per-attempt
judged-pair rule (2026-12-04) go with the pass model they were written for.

## Alternatives rejected

- **Keep per-attempt pairs with a pooled rule.** Same agent runs, three times
  the judge calls, and the grader never sees that the variation is within one
  build.
- **Keep the re-check for regressions.** Its cost (a second pass on flagged
  cases) bought a repeatability check that group comparison now gives the judge
  directly; the re-check was also the source of the cap, the skip reasons and
  the odd 5-of-6 rule.
- **Keep `JUDGE_MODEL` as an env var.** Every workflow set the same id, the
  provider map existed for one model, and the guard job has no gateway key.
  One constant removes the resolution path and the failure mode of an unset
  variable.

## Revisit if

A single judge call over three runs per arm turns out to miss regressions that
repeat across attempts, or a second model needs to be compared against the
hardcoded one.
