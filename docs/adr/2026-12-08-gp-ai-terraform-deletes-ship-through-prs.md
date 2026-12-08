---
title: gp-ai Terraform deletes and replacements ship through PRs
status: active
decided_by: [swain]
date: 2026-12-08
code: ['pending']
scope:
  - packages/gp-ai/infrastructure/scripts/ci-apply-root.sh
  - .github/workflows/gp-ai.yml
supersedes: []
superseded_by:
---

# gp-ai Terraform deletes and replacements ship through PRs

## Decision

After merge, the release train applies each gp-ai root's saved plan, including
Terraform deletes and replacements, first in dev and then in prod through the
normal promotion gates. PR plans still flag deletes and replacements for dev
only. Terraform lifecycle protections and deployment permissions stay in place.

Reviewers must check dependencies in both environments. Remove references in an
earlier release before deleting a resource or output that another root or service
uses. The release train does not enforce that order across services.

## Context

The blanket refusal made routine infrastructure retirement a manual task. The
[swarm alert migration](2026-11-23-gp-ai-pipeline-failures-go-to-the-swarm.md) and
[Slack notifier retirement](2026-11-23-the-shared-slack-notifier-is-decommissioned.md)
both dropped subscriptions from state without deleting them. Those decisions and
already-forgotten resources are unchanged.

## Alternatives rejected

- **Keep destructive applies manual.** This leaves normal infrastructure changes
  split between reviewed Terraform and out-of-band cleanup.
