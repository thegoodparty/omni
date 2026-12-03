---
title: Store each analytics event modification in a dated intent file
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4215', '#4240']
supersedes: []
scope:
  - docs/analytics-intents/**
  - scripts/analytics-governance/**
  - scripts/analytics-event-diff.ts
  - .github/workflows/analytics-guard.yml
  - .github/workflows/analytics-approval.yml
---

# Store each analytics event modification in a dated intent file

## Decision

The guard requires a new dated YAML file for each detected event change, including additions and changed call arguments. Each file records one event modification and the reason supplied by the human who requested it. An old record cannot authorize a new change. Existing OKR and dead-listing rules still apply.

The monitor reads dated files and historical `intents:` rows. Amplitude Govern remains the system of record for event status. Triage clears a synced legacy row, but marks a dated file synced by filename without editing or deleting the record. The newest synced decision defers to Govern rather than reviving an older pending intent. This applies the inbox decision in `2026-12-02-analytics-intent-ledger-is-an-inbox.md` to immutable files.

`2026-12-03-require-analytics-approval-only-for-key-metrics.md` still governs approval.
This record changes only where event intent is recorded.

## Context

Appending to the same YAML list makes otherwise unrelated event PRs conflict. Dated files let each PR add its own record without editing a shared file or rewriting the history. Product Analytics can consume the files downstream without changing the merge check.

## Alternatives rejected

- Sort records in a shared list: writers still edit the same file and can conflict in the same area.
- Use Delegate to detect event changes: the merge decision needs a reproducible local test.
- Require an additional human reviewer on all analytics changes: ordinary changes only need their intent recorded.
