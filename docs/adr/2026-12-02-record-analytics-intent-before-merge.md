---
title: Record analytics event intent before merging
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4215']
scope:
  - scripts/analytics-event-diff.ts
  - scripts/analytics-governance/**
  - packages/runbooks/scripts/python/monitored_events.yaml
  - .github/workflows/analytics-guard.yml
  - .github/workflows/analytics-approval.yml
---

# Record analytics event intent before merging

## Decision

The Analytics Guard compares the merge base and the PR deterministically. For each changed event it detects, the PR must add an intent to the existing `intents:` ledger in `monitored_events.yaml`. The human who requested the change supplies the reason, and an agent can record it. An old entry cannot authorize a new change. Existing OKR and dead-listing rules still apply.

The Analytics Approval check reads active metric anchors from the base branch. Only changes touching those events need an additional Product or Analytics approval on the current PR head. Delegate's general review remains independent.

## Context

Event consumers could tell an event went quiet but could not tell if it broke or was intentionally moved or retired. The pre-merge rules already consumed a ledger for a small set of changes. Using the same ledger and replacing the analytics Python toolchain with TypeScript keeps one implementation language and one record of intent.

## Alternatives rejected

- Delegate or a model as the event-change gate: the result needs to be reproducible locally and in CI.
- Require an additional human reviewer on every event change: most changes need a record, not another reviewer.
- CODEOWNERS for the extra approval: a shared registry or call-site path cannot distinguish an active metric from ordinary tracking.
