---
title: Store each analytics event modification in a dated intent file
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4215', '#4240']
supersedes: [2026-12-02-record-analytics-intent-before-merge.md]
scope:
  - docs/analytics-intents/**
  - scripts/analytics-governance/**
  - scripts/analytics-event-diff.ts
  - .github/workflows/analytics-guard.yml
  - .github/workflows/analytics-approval.yml
---

# Store each analytics event modification in a dated intent file

## Decision

The guard requires a new dated YAML file for each detected event change, including additions and changed call arguments. Each file records one event modification and the reason supplied by the human who requested it. An old record cannot authorize a new change. The previous shared ledger remains historical input for downstream readers. Existing OKR and dead-listing rules still apply.

Only changes to events tied to active key metrics need an additional designated human approval on the current commit. The approval check reads anchors from the base branch. Code-owner review protects edits to the checks, not event changes. Delegate's general review remains independent.

## Context

Appending to the same YAML list makes otherwise unrelated event PRs conflict. Dated files let each PR add its own record without editing a shared file or rewriting the history. Product Analytics can consume the files downstream without changing the merge check.

## Alternatives rejected

- Sort records in a shared list: writers still edit the same file and can conflict in the same area.
- Use Delegate to detect event changes: the merge decision needs a reproducible local test.
- Require an additional human reviewer on all analytics changes: ordinary changes only need their intent recorded.
