---
title: A suite is WORSE only when a case repeats a strong regression
status: superseded
decided_by: [dealvz]
date: 2026-11-30
code: ['#4146']
scope:
  - packages/judge/src/stats.ts
  - packages/judge/src/pairwise.ts
  - packages/judge/src/reporter.ts
  - packages/judge/src/noiseList.ts
supersedes: ['2026-11-25-judge-verdicts-follow-confirmed-case-changes.md']
superseded_by: 2026-12-17-the-pairwise-grader-is-one-holistic-verdict.md
---

# A suite is WORSE only when a case repeats a strong regression

## Decision

A suite is **WORSE** only when some case passes all four:

1. Its first pass confirms a regression on a criterion: both grading orders, in
   at least two of three attempts.
2. A re-check of that case confirms a regression on the same criterion.
3. At least 5 of the 6 attempts across both passes read it worse, and none
   reads it better.
4. That case and criterion are not on the checked-in noise list
   (`packages/judge/src/noiseList.ts`).

Every other first-pass regression is a **possible regression**: reported with
its attempt counts, never WORSE, and never a pass. A re-check that could not
run makes the suite **CAN'T JUDGE**. At most 4 cases a suite are re-checked; a
case over the cap is a possible regression. A re-check never runs against a
candidate or base that changed since the case's first pass. There is no
suite-level balance test.

What stands from the record this replaces: verdicts are read case by case and
never pooled; improvements on other cases do not cancel a regression; neither
the verdict nor the report uses p-values; a grading disagreement is not a tie;
thin coverage is an execution status, not a quality verdict; and the guard
stays advisory.

## Context

On PRs whose diff could not reach the suite, the single-pass rule called 16 of
23 judged suite comparisons WORSE, against 2 of 30 under the pooled rule it
replaced. Replaying this rule on the same audit's same-case run pairs
confirms 1 without the noise list and none with it
(`packages/judge/src/fixtures/noiseReplay.json`, held by
`recheckReplay.test.ts`). The pair it confirms is
`priority_flow`/`scenario-complaint-to-problem`, and the fixture no longer
carries it: the case read WORSE with nothing changed, so it was retired and
its appearances went with it, leaving 151 pairs and none confirmed either way.
Some readings are steady rather than chance, such as
a dev-against-preview difference, and only a record of what regresses with no
change keeps them out of WORSE.

## Alternatives rejected

- **Re-check, any criterion.** About one no-change suite in four stays WORSE.
- **Regressing cases must outnumber improving ones.** Lets improvements
  elsewhere hide a one-case regression again.
- **Two cases must repeat.** Blind to the commonest real shape, a change that
  breaks one behavior.
- **The old pooled p-value rule.** The masking the replaced record removed.
- **Five attempts on every case.** Pays more on every run for what the
  re-check does only on flagged cases.

## Revisit if

The planted-regression check misses an obvious plant, or the noise list grows
past a handful of entries per suite.
