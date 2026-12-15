---
title: Run analytics checks from the default branch
status: superseded
superseded_by: 2026-12-16-designated-reviewers-self-approve-key-metric-changes.md
decided_by: [swain]
date: 2026-12-03
code: ['#4244', '#4249']
supersedes: [2026-12-03-require-analytics-approval-only-for-key-metrics.md]
scope:
  - .github/workflows/analytics-guard*.yml
  - .github/workflows/analytics-approval*.yml
  - scripts/analytics-governance/**
---

# Run analytics checks from the default branch

## Decision

Evaluate intent and key-metric approval using workflows and code from `main`. The
workflows read the PR's Git objects but never run its code. An unprivileged review
signal triggers a rerun; the evaluator reads the reviews directly from GitHub. A
change to a key metric or to an event it counts requires one designated reviewer
on the current head. Ordinary event changes need intent, not another reviewer.

Notify the configured Slack channel at most once per blocked PR using a bot-authored
PR comment as the reservation. A failed or ambiguous send does not trigger another
ping. Notification is independent of the verdict.

## Context

A PR could previously modify the same workflow that judged it. `pull_request_target`
lets GitHub use the trusted definition without an additional GitHub App or code-owner
review. GitHub's status rules still identify a check by its name and provider, so PR
review must reject a different workflow that publishes the same name.

## Alternatives rejected

- Run the decision in the PR workflow: pinning the script alone does not pin its caller.
- Use code owners or a separate GitHub App: the additional human gate or service is
  unnecessary for this rollout.
