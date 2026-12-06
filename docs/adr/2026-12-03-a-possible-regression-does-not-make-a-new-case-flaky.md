---
title: A new eval case is stable after ten ties, possible regressions included
status: superseded
decided_by: [dealvz]
date: 2026-12-03
code: ['#4242']
scope:
  - packages/judge/src/stability/**
  - .github/workflows/judge-case-stability.yml
  - .github/scripts/judge-added-cases.ts
supersedes: [2026-12-02-new-eval-cases-must-tie-ten-times.md]
superseded_by: 2026-12-06-a-new-case-fails-on-better-only-when-it-holds-in-all-three-pairs.md
---

# A new eval case is stable after ten ties, possible regressions included

## Decision

A case the case scout adds may join its suite once it reads NO DIFFERENCE
FOUND on identical code 10 times. Only a counted WORSE or BETTER makes it
flaky. A possible regression on a tie is reported in the case's tally but does
not count against it, matching the PR guard, which notes possible regressions
and never fails a PR on them, so a case whose only noise is possible
regressions cannot raise a false alarm there.

The rest of the record this replaces stands: a run that measured nothing is
run again, up to 5 extra runs a case; a case short of 10 counted runs is
unchecked; the workflow runs dev against dev on the scout's `case-scout/` PRs.

## Context

The agreed rule from 2026-12-01 was 10 ties on identical code; #4207 also
failed a case on any possible regression. In the sweep on closed PR #4229 (run
47060098083), `baseline-where-do-i-start` read NO DIFFERENCE FOUND 10 of 10
times and was marked flaky for 2 possible regressions on run 10, and 4 other
cases stopped early as flaky on a possible regression alone.

## Alternatives rejected

- **Keep failing on any possible regression.** Stricter than the guard the
  check protects, so it throws away cases that could never cause the false
  alarm it exists to prevent.
