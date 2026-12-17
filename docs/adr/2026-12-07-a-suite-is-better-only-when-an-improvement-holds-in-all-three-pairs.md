---
title: A suite is BETTER only when an improvement holds in all three pairs
status: superseded
decided_by: [dealvz]
date: 2026-12-07
code: ['#4321']
scope:
  - packages/judge/src/stats.ts
  - packages/judge/src/reporter.ts
  - packages/judge/src/stability/**
  - .github/workflows/judge-case-stability.yml
supersedes:
  [
    2026-12-06-a-new-case-fails-on-better-only-when-it-holds-in-all-three-pairs.md,
  ]
superseded_by: 2026-12-17-the-pairwise-grader-is-one-holistic-verdict.md
---

# A suite is BETTER only when an improvement holds in all three pairs

## Decision

The judge confirms an improvement only when both grading orders read it on the
same criterion, toward the candidate, in all 3 first-pass attempts. Only a
confirmed improvement makes a case or suite BETTER. One read in exactly 2 of 3
is a **possible improvement**: kept on the case tally and the suite verdict
(`possibleImprovements`) with its attempt counts and evidence, listed in every
report, never BETTER and never a failure. A suite with only possible
improvements reads NO DIFFERENCE FOUND. Pass 2 attempts never count toward an
improvement.

A regression is still confirmed on 2 of 3 and must pass the re-check, so WORSE,
the re-check, CAN'T JUDGE and the noise list are unchanged.

In the case stability check, any counted WORSE or BETTER makes a new case
flaky. A possible regression or a possible improvement does not.

## Context

A regression must survive a re-check (5 of 6 attempts, per
`2026-11-30-a-suite-is-worse-only-when-a-case-repeats-a-strong-regression.md`)
before it is WORSE; an improvement needed only 2 of 3 first-pass attempts and
got no re-check. On identical code about one Campaign Assistant run in ten read
BETTER (17 of 179), so BETTER was mostly chance. The stability check had worked
around this alone (the record this replaces), so BETTER meant one thing there
and another in local runs and the guard.

Replaying the 151 counted same-code runs of 2026-12-03's three Campaign
Assistant stability rounds, 10 of 11 BETTER runs read NO DIFFERENCE FOUND under
this rule, and every run counts against its case exactly as it did before
(`packages/judge/src/stability/stabilityReplay.test.ts`). The noise audit still
has 4 no-change appearances with a 3-of-3 improvement in other suites, so this
does not remove every BETTER on identical code.

## Alternatives rejected

- **Re-check improvements like regressions (5 of 6).** Symmetric, but adds
  attempts and run time on about one run in ten for the same effect on
  identical code.
- **Relabel only in the stability check or the guard comment.** Leaves BETTER
  meaning different things in local runs, the stability check and the guard.
- **Require every judged attempt rather than 3.** A case with 2 judged attempts
  would read BETTER on 2 of 2.

## Revisit if

A real improvement that shows in about two attempts in three keeps reading as
only possible, or the judge gains a re-check for improvements.
