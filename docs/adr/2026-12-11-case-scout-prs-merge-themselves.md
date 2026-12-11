---
title: A prod case scout PR merges itself once its checks and review pass, with no stability step
status: active
decided_by: [dealvz]
date: 2026-12-11
code: ['#4473']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff_checks.cases.json
supersedes: []
superseded_by:
---

# A prod case scout PR merges itself once its checks and review pass, with no stability step

## Decision

Delegate's `case-scout-handoff` workflow appends each night's cases to the
suite's `knownFailing` list and, for a prod batch, turns on GitHub auto-merge
(merge commit) when it opens the PR. The PR merges once the required checks
and the review bot pass. A dev batch's PR stays a draft. The workflow's
stability step, which waited up to three hours for the case stability check
and removed flaky cases, is removed.

## Context

Scout cases are now assertion cases that land in `knownFailing`, which the PR
guard never runs
(`2026-12-11-chat-assertion-cases-live-in-a-json-list-with-a-known-failing-side.md`).
A merged scout case therefore blocks no PR, and a flaky one costs nothing
until someone moves it to `active` in a fix PR, where it has to pass. The
pairwise stability check was built to keep flaky cases out of suites that
blocked merges, and it has been paused since 2026-12-09.

## Alternatives rejected

- A person merges each case PR: one more manual step a night for a change
  that cannot block anyone.
- Keep the stability step: it ran pairwise suites that no longer judge
  anything, and its wait held each PR for up to three hours.

## Revisit if

Scout cases start landing in `active`, or a merged case PR turns out to need
review that the checks and the review bot do not give.
