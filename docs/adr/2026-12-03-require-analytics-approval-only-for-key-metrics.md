---
title: Require extra analytics approval only for key-metric changes
status: superseded
superseded_by: 2026-12-03-run-analytics-checks-from-main.md
decided_by: [swain]
date: 2026-12-03
code: ['#4244']
supersedes: [2026-12-02-record-analytics-intent-before-merge.md]
scope:
  - .github/workflows/analytics-guard.yml
  - .github/workflows/analytics-approval.yml
  - scripts/analytics-governance/**
---

# Require extra analytics approval only for key-metric changes

## Decision

Ordinary analytics changes need a human-confirmed intent in the same PR, not another reviewer. Only changes to a key metric or an event it counts require a designated Product or Analytics reviewer to approve the current commit. Delegate's general review is independent.

There is no code-owner review requirement for the analytics workflows or guard. Analytics Guard remains required; Analytics Approval becomes required after its approval and invalidation paths are verified on a live PR. Both use normal GitHub Actions checks, not a separate GitHub App. The evaluators read base-branch code, but a PR can edit the YAML that reports either result. We accept that limitation and rely on normal PR review to catch changes to the gate, as with other required CI jobs. Scheduled monitoring and publishing run independently.

## Context

The earlier rollout used a code-owner rule to protect workflow edits. This added human review for changes that do not affect a key metric. Removing the rule keeps approval tied to the event and metric change itself.

## Alternatives rejected

- Require code-owner approval for guard or workflow edits: it adds a distinct human gate based on file paths.
- Publish the results from a separate GitHub App: it would protect the result from PR workflow edits, but adds infrastructure beyond the standard CI checks we need.
