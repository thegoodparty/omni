---
title: A new eval case must tie ten times before it joins a suite
status: active
decided_by: [dealvz]
date: 2026-12-02
code: ['#4207']
scope:
  - packages/judge/src/stability/**
  - .github/workflows/judge-case-stability.yml
  - .github/scripts/judge-added-cases.ts
supersedes: []
superseded_by:
---

# A new eval case must tie ten times before it joins a suite

## Decision

Eval cases are treated like flaky end-to-end tests. A case the case scout adds
may join its suite only once it reads NO DIFFERENCE FOUND, with no possible
regression, on identical code 10 times. A run that measured nothing (CAN'T
JUDGE, VOID, an arm that changed mid-run) is run again, up to 5 extra runs a
case; a case short of 10 counted runs is unchecked, not passed. Any counted
WORSE, BETTER or possible regression makes the case flaky.

The check is a script in `packages/judge/src/stability/`, runnable by an
engineer with the pairwise environment, and a GitHub Actions workflow that
runs it on the scout's `case-scout/` PRs with the secrets the guard already
uses. Both arms must serve the same code for the suite: before every run the
guard's base check is applied to the two commits the arms serve, and a case
whose arms differ under the suite is unchecked, never flaky.

## Context

Many cases read WORSE or BETTER with nothing changed, so the PR guard raised
false alarms on PRs that could not have caused them; 19 such cases were
deleted in #4168. On 2026-12-01 Daniel and Swain agreed new cases should prove
they hold still before they can do that. The scout opens up to three cases a
night, so the check runs one case at a time to keep its load on the shared
Anthropic key and on dev bounded.

## Alternatives rejected

- **The Delegate swarm runs the evals.** It would need `CLERK_SECRET_KEY` and
  `ANTHROPIC_API_KEY` copied onto a box that holds no Anthropic credential by
  design, and its results would be invisible to the PR.
- **A weekly job graduates "shadow" cases from real guard runs.** A new case
  may not run in a given week, since the guard only runs suites a PR reaches.
- **Widening the noise list.** It is per case and criterion, so it grows with
  every flaky case instead of keeping them out.

## Revisit if

The guard stops raising false alarms from new cases, or a case-only PR stops
getting a gp-api preview.
