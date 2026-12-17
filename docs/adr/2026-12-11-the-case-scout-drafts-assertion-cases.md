---
title: The case scout drafts assertion cases and reads the assertion case lists
status: active
decided_by: [agent]
date: 2026-12-11
code: ['#4473']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/contracts/src/caseScout/**
  - packages/gp-api/src/chats/evals/caseScoutBench/**
supersedes: []
superseded_by:
---

# The case scout drafts assertion cases and reads the assertion case lists

## Decision

The drafter writes 1 to 4 `statements` instead of one `handledWhen`, under
statement rules in its prompt. The handoff is contract version 2, whose case
is the assertion list's case plus `suite` and `severity`. Only agents with an
assertion suite are sent (`HANDOFF_SUITES`, today `chief_of_staff` to
`chief_of_staff_checks`); everything else stays in gp-api (the scout's state is
a Postgres table now: `2026-12-17-case-scout-state-is-a-table-not-a-bucket.md`).
For duplicates
and the cap the scout reads `<suite>.cases.json` off main, both lists, with
`AssertionCaseListSchema`, instead of lexing the pairwise suite's source.

## Context

On 2026-12-09 the pairwise chat suites were skipped and the PR guard moved to
assertion suites; a case appended to a pairwise suite is never run. A Dec 10
test on 456 saved replies found long `handledWhen` sentences fail on wording
(one passed 4 of 126 unchanged replies), and a Dec 11 test of the statement
rules removed those failures while still catching a real break 97.9% of the
time. Old bundles (written to the bucket before the state moved to a table)
hold `handledWhen` drafts; they stay readable and are never sent.

## Alternatives rejected

- Keep version 1 and pack statements into `handledWhen`: Delegate would write
  pairwise-shaped cases nothing runs.
- Keep sending pairwise cases for Campaign Assistant until its suite exists:
  cases nothing runs, and a second shape for Delegate to handle.
- Keep the source lexer for a TypeScript case array: the JSON list has a
  schema both the suite and the scout parse.

## Pending

This replaces what `2026-11-25-case-scout-reads-the-judged-suites.md` decided.
That record names a human decider, so it is marked superseded only once they
confirm. Sending resumed in dev once Delegate's instruction took version 2
(`2026-12-13-case-scout-sends-to-delegate-in-dev.md`).

## Revisit if

another agent gets an assertion suite (add it to `HANDOFF_SUITES` and
`SUITE_PATHS`, as Campaign Manager's was), or pairwise suites resume.
