---
title: Require extra analytics approval only for key-metric changes
status: active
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

There is no code-owner review requirement for the analytics workflows or guard. The existing Actions approval check is advisory until its status can be published by a service the PR cannot change. The required Analytics Guard still enforces intent and the existing OKR and dead-listing rules. Run scheduled monitoring and publishing independently of merge checks.

## Context

The earlier rollout used a code-owner rule to protect workflow edits. This added human review for changes that do not affect a key metric. Removing the rule keeps approval tied to the event and metric change itself.

## Alternatives rejected

- Require code-owner approval for guard or workflow edits: it adds a distinct human gate based on file paths.
- Require the current Actions status as-is: the PR can edit the workflow that reports it.
