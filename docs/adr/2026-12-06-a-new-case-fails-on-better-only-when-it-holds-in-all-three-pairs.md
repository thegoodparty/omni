---
title: A BETTER makes a new eval case flaky only when it holds in all three pairs
status: superseded
decided_by: [dealvz]
date: 2026-12-06
code: ['#4304']
scope:
  - packages/judge/src/stability/**
  - .github/workflows/judge-case-stability.yml
  - .github/scripts/judge-added-cases.ts
supersedes: [2026-12-03-a-possible-regression-does-not-make-a-new-case-flaky.md]
superseded_by: 2026-12-07-a-suite-is-better-only-when-an-improvement-holds-in-all-three-pairs.md
---

# A BETTER makes a new eval case flaky only when it holds in all three pairs

## Decision

In the case stability check, a run that reads BETTER counts against a new case
only when one improvement (the same criterion, toward the candidate) is read by
both grading orders in all 3 first-pass pairs. A BETTER confirmed in only 2 of 3
pairs still counts toward the 10 runs, is shown in the stability comment and its
JSON, and does not make the case flaky, the same way a possible regression does
not.

Nothing else changes: 10 counted runs on identical code, a counted WORSE makes
the case flaky, a possible regression is forgiven, and a run that measured
nothing is run again, up to 5 extra runs a case. The judge's own verdicts and
labels, and the PR guard, are untouched: a 2-of-3 improvement is still BETTER
everywhere else.

## Context

A regression must pass a re-check (5 of 6 attempts) before it is WORSE, and the
stability check forgives the ones that do not. A BETTER gets no re-check, so
under the 2026-12-03 rule one 2-of-3 improvement failed the case. Replaying the
151 counted same-code runs of the three Campaign Assistant stability rounds on
2026-12-03 (workflow runs 47060098083, 47164225420 and 47202346937), 11 read
BETTER and only 1 of those held in all 3 pairs. At those rates a case with
nothing wrong passes 10 in a row about 44% of the time under the old rule and
about 88% under this one. Nearly every case the old rule failed in the last
round failed on a single BETTER on an open criterion.

## Alternatives rejected

- **Keep failing on any counted BETTER.** It fails on grader noise in one
  direction while forgiving it in the other, and threw out most new cases.
- **Fail only on a counted WORSE.** Matches what the guard acts on, but lets a
  case that reads BETTER every time on identical code into the suite, which
  makes a suite BETTER mean less.
- **Re-check a BETTER like a regression (5 of 6).** Symmetric, but it changes
  the judge, not only this check, and spends 3 more attempts a side on every
  BETTER before it can be measured.

## Revisit if

A case that passed under this rule reads BETTER on identical code often enough
in the guard to mislead, or the judge gains a re-check for improvements.
