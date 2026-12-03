---
title: Record analytics event intent before merging
status: superseded
superseded_by: 2026-12-03-require-analytics-approval-only-for-key-metrics.md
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

The Analytics Approval check reads active metric anchors from the base branch. Only changes touching those events need an additional Product or Analytics approval on the current PR head. Delegate's general review remains independent. Code-owner review protects edits to the checks themselves, not event changes.

## Context

Event consumers could tell an event went quiet but could not tell if it broke or was intentionally moved or retired. The pre-merge rules already consumed a ledger for a small set of changes. The TypeScript guard uses the same ledger and runs the detector without a model or Python dependency. Scheduled monitoring and page publishing are outside this change.

## Alternatives rejected

- Delegate or a model as the event-change gate: the result needs to be reproducible locally and in CI.
- Require an additional human reviewer on every event change: most changes need a record, not another reviewer.
- CODEOWNERS for event approvals: a shared registry or call-site path cannot distinguish an active metric from ordinary tracking.
