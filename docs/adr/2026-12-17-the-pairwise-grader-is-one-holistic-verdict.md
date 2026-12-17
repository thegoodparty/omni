---
title: The pairwise grader is one holistic verdict
status: superseded
decided_by: [swain]
date: 2026-12-17
code: []
scope:
  - packages/judge/**
supersedes:
  - 2026-11-30-a-suite-is-worse-only-when-a-case-repeats-a-strong-regression.md
  - 2026-12-04-every-pairwise-attempt-must-be-judged.md
  - 2026-12-07-a-suite-is-better-only-when-an-improvement-holds-in-all-three-pairs.md
superseded_by: 2026-12-17-each-pairwise-case-is-three-runs-per-arm-and-one-judge-call.md
---

# The pairwise grader is one holistic verdict

## Decision

The general grader compares two outputs in one model call and returns
`{ preference: 'A' | 'B' | 'same', reason }`. Cases carry no grading fields at
all (`CaseGrading` is removed with `condition`, `handledWhen` and `dimensions`).
One blind presentation order per attempt, alternating across a case's three
attempts (attempt 1 base-first, 2 candidate-first, 3 base-first; the re-check
mirrors the first pass). The model call goes through one judgment layer
(`generateText` + `Output.object`, prose-then-JSON recovery,
`structuredOutputMode`, output cap, timeout and one retry policy) shared by the
pairwise grader, `judgeStatement` and `judgeModel`. Web search is always on,
through Anthropic's server-side web search tool (`webSearch_20250305`), so both
the judge inference and its search run on `ANTHROPIC_API_KEY`. No Bedrock path
and no AWS credentials.

**BETTER and WORSE stay as deterministic aggregations of those preferences.**
A regression is confirmed when at least two of three first-pass attempts prefer
the base; a re-check of that case must confirm it, with at least 5 of the 6
attempts preferring the base and none preferring the candidate. An improvement
is confirmed only when all three first-pass attempts prefer the candidate. Every
pair in either pass must earn a judgment: an
arm that produced no usable output, or a grader call that still failed after its
retries, leaves a pair unjudged, and any unjudged pair fails its case and the
suite as CAN'T JUDGE (a judged tie counts as judged). The report keeps the
evidence from judged pairs and names each missed pair. The suite is VOID when
the candidate's commit moves between the suite's start and end. The
possible-regression and possible-improvement reporting taxonomies are removed,
and the noise list is gone.

The PR guard keeps registering pairwise suites as skipped while
[ADR 2026-12-09](2026-12-09-the-pr-guard-runs-preview-backed-assertions.md)
stands. The case stability check, the pass-rule consistency CLI, the stop file
and the dead guard-verdict CLI are removed. There is no invocation-wide stop
file shared between suites: a grader error that is not retryable (a refused
credential, for one) is thrown on its first try, and any grader failure leaves
that pair unjudged and fails its case as CAN'T JUDGE while other cases still
run.

## Context

The per-criterion grader asked for a slot per dimension, both output orders per
pair, and an audit of which criteria agreed, and it drifted from a prototype
general grader that answered one preference and reason far more cheaply. Most of
the runner's complexity (cross-worker stop files, per-arm commit watches, base
commit re-check gating, possible-change tables) served reporting rather than the
blocking rule. Swain chose one holistic verdict, kept the deterministic
WORSE/BETTER aggregation and alternating presentation order, dropped the case
grading fields and the noise list. The runtime is split by role (`pairwise.ts`,
`general-grader.ts`, `arm.ts`, `chatTurns.ts`, `reporter.ts`), and the grader's
web search is always on through Anthropic's own tool, on the same
`ANTHROPIC_API_KEY` the model uses.

## Alternatives rejected

- **Both orders per pair, both must agree.** Twice the grader spend for a
  position-bias guard that alternating one-order attempts already cover.
- **Drop BETTER with the taxonomy.** The genuine improvement signal needs no
  re-check, so it stays as the all-three-attempts aggregation.
- **Web search off by default.** The judge already holds its model's credential,
  so Anthropic's server-side search costs no new setup and there is no env flag.
- **Judge inference on Bedrock, with AgentCore search.** Removed: it needed AWS
  credentials the guard role lacked, and the Anthropic key the judge already
  uses carries both the model call and its web search.
- **Keep the stability and consistency tooling.** Both are paused and their
  result schemas kept removed machinery alive.
- **Keep the noise list.** Exempting a case from WORSE hides a real regression
  from the only thing that blocks; the re-check's 5-of-6 bar is the guard.

## Revisit if

Pairwise suites are re-enabled for the guard, or a real improvement that shows
in about two attempts in three keeps reading as only NO DIFFERENCE FOUND.
