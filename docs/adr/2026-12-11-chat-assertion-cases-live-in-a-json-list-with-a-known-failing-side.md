---
title: Chat assertion cases live in a JSON list with a known-failing side the PR guard never runs
status: active
decided_by: [agent]
date: 2026-12-11
code: ['#<this PR>']
scope:
  - packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff_checks.*
  - packages/contracts/src/caseScout/AssertionCaseList.schema.ts
supersedes: []
superseded_by:
---

# Chat assertion cases live in a JSON list with a known-failing side the PR guard never runs

## Decision

A chat agent's assertion suite keeps its cases in `<suite>.cases.json` next to
`<suite>.eval.ts`, validated by `AssertionCaseListSchema` in contracts. A case is
fictional turns, a `condition` for people, and 1 to 4 `statements`, each judged
alone against the transcript by `expectResult`. The file has two lists. `active`
runs everywhere, including the required "AI Evals" check. `knownFailing` runs
only when `JUDGE_KNOWN_FAILING` is `'1'`, which the guard never sets. A case
moves from `knownFailing` to `active` in the PR that fixes the agent, after a run
shows it failing before and passing after.

## Context

The case scout drafts a case from a chat that went badly, so on current code its
statements are false by design. With "AI Evals" required, one such case in a
suite the guard picks would block every PR that reaches that agent. Delegate,
which writes the scout's cases into the repo, is outside omni, so the list is
data with a contract rather than code it edits.

## Alternatives rejected

- Cases as TypeScript arrays in the eval file: the scout reads suites with a
  source lexer and pins it against the suite's AST, which cannot follow a mapped
  array; a JSON list is read with Zod instead.
- A second `skip: true` suite for failing cases: it never runs, not even locally,
  and adds a second suite name to the guard's maps.
- Adding a scout case only together with its fix: the scout's output becomes a
  to-do list nobody sees.
- A per-case expected-failure flag in the judge: a judge change, and a case that
  starts passing would need its own handling.

## Revisit if

Something runs `knownFailing` on a schedule and reports cases that start passing,
or the guard gains a non-blocking lane.
