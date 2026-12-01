---
title: Compliance setup proves behavior with fake tools
status: active
decided_by: [agent]
date: 2026-11-30
code: ['#4140']
scope:
  - packages/gp-api/src/campaigns/tcrCompliance/complianceSetupAgent/**
  - .github/workflows/compliance-setup-eval.yml
---

# Compliance setup proves behavior with fake tools

## Decision

Keep `compliance_setup` on the same AI SDK runner as other background agents.
Compare its tool calls and output against the expected behavior of the PMF
workflow, using synthetic inputs and in-process fakes. Run the real prompt
and model on the PR, but do not give the eval a database, app URL, or any
vendor tool. The public judge run route still refuses this agent.

This is the write-action exception anticipated by the
[agent migration ADR](2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md).
The PR still needs a passing eval, Delegate approval, and rollback-safe run
ownership across engines. It does not need a deployed PMF-versus-SDK judge run.

## Context

A normal judge run can buy a domain, publicly publish a campaign website, and
submit a Campaign Verify request to Peerly. Reverting engine selection would
not reverse those effects. The decisions under test are which tools to call,
what the agent skips, and when it waits or stops, not vendor behavior.

## Alternatives rejected

- **Deployed pairwise eval.** Both deployed arms would need a separately
  secured dry-run surface. The existing run routes are not that surface.
- **A scripted model.** It tests executor plumbing, but cannot show that the
  prompt still makes the decisions the workflow needs.
