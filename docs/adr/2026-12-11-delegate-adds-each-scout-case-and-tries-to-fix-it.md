---
title: Delegate adds each scout case to the active list and tries to fix the agent in the same PR, which a person merges
status: active
decided_by: [dealvz, swain]
date: 2026-12-11
code: ['#4473']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff_checks.cases.json
  - packages/gp-api/src/chats/general/campaign-manager/campaign_assistant_checks.cases.json
supersedes: []
superseded_by:
---

# Delegate adds each scout case to the active list and tries to fix the agent in the same PR, which a person merges

## Decision

For each case in a prod batch, Delegate's `case-scout-handoff` workflow opens
one PR. The PR adds the case to the suite's `active` list and changes the agent
so the case passes. The PR's own "AI Evals" check judges the fix. Delegate
pushes up to 5 fixes, and fixes the cause rather than the statements, the
judge, eval files or timeouts. If the case still fails, Delegate says so at
the top of the PR. The reviewer then decides whether to move the case to
`knownFailing` and merge it without a fix. Nothing auto-merges: a person
reviews every case PR, because it changes agent code. A dev batch opens one
draft PR adding its cases to `knownFailing`, with no fix attempts. There is no
stability step.

## Context

A case on `knownFailing` gives no value until someone gets it passing. Delegate
already fixes bugs well, so the fix attempt comes with each case. The known
risk is a fix that targets the symptom and satisfies the statements without
fixing the bug. A human review of each PR, and the rules against touching the
statements or the eval setup, are there for that. Delegate holds no model
credential, so it cannot run the eval; the PR's required check is the only
judge.

## Alternatives rejected

- Add each case to `knownFailing` and auto-merge the PR: safe, but the case
  sits unfixed until someone picks it up.
- Fix automatically and auto-merge the fix: too early to trust unreviewed
  agent changes.

## Revisit if

Delegate's fix PRs prove reliable enough to merge without review, or the
"AI Evals" spend per case PR is too high.
