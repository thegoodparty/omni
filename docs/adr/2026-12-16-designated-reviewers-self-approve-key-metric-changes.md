---
title: A designated analytics reviewer's own key-metric PR needs no second approval
status: active
decided_by: [datawithtristan]
date: 2026-12-16
code: ['#4572']
scope:
  - .github/workflows/analytics-guard*.yml
  - .github/workflows/analytics-approval*.yml
  - scripts/analytics-governance/**
supersedes: [2026-12-03-run-analytics-checks-from-main.md]
---

# A designated analytics reviewer's own key-metric PR needs no second approval

## Decision

Evaluate intent and key-metric approval using workflows and code from `main`. The
workflows read the PR's Git objects but never run its code. An unprivileged review
signal triggers a rerun; the evaluator reads the reviews directly from GitHub. A
change to a key metric or to an event it counts requires one designated reviewer
on the current head. Ordinary event changes need intent, not another reviewer.

When the PR's author is a designated reviewer (`ANALYTICS_APPROVERS`) and GitHub's
push activity shows only that login pushing to the branch since it was created, the
check passes without another approval. A push by anyone else, a fork, or a history
that does not reach the head brings the approval back, so a branch a reviewer opened
cannot carry someone else's change. Delegate's review, the intent record and the
other required checks still apply.

Notify the configured Slack channel at most once per blocked PR using a bot-authored
PR comment as the reservation. A failed or ambiguous send does not trigger another
ping. Notification is independent of the verdict.

## Context

The designated reviewers are the people who decide what a key metric means. GitHub
never lets an author approve their own PR, so when one of them changed a key metric
the PR waited on one of the other two, which slowed the people the gate exists to
serve. The intent record still captures why each change was made.

A PR could previously modify the same workflow that judged it. `pull_request_target`
lets GitHub use the trusted definition without an additional GitHub App or code-owner
review. GitHub's status rules still identify a check by its name and provider, so PR
review must reject a different workflow that publishes the same name.

## Alternatives rejected

- Trust commit authors: the author email is whatever the committer writes, so
  anyone with push access could claim to be a reviewer.
- Keep requiring a second designated reviewer: it blocks the metric owners' own
  changes for no gain over the intent record and Delegate's review.
- Run the decision in the PR workflow: pinning the script alone does not pin its caller.
- Use code owners or a separate GitHub App: the additional human gate or service is
  unnecessary for this rollout.
