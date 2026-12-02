---
title: Compliance setup uses the standard pairwise judge
status: active
decided_by: [swain]
date: 2026-12-02
code: ['#4201']
scope:
  - packages/gp-api/src/agents/agentRunRoutes.service.ts
  - packages/gp-api/src/campaigns/tcrCompliance/complianceSetupAgent/**
  - docs/agent-evals.md
---

# Compliance setup uses the standard pairwise judge

## Decision

Compare `compliance_setup` through the same signed-in dev and preview judge
routes as the other background agents. The deployments already route domain
purchases and Peerly requests to vendor mocks. Use a fresh test campaign for
each arm and assert the resulting product and mock-vendor state, not the
shape of either engine's artifact. The judge does not select the engine or
check vendor mode; the [deployment requires those mocks](2026-12-02-docker-built-dev-refuses-live-vendors.md).
Production still has no judge run route.

## Context

The known-answer suite on the migration PR used a real model with fake
in-process tool responses. It did not compare the PMF Engine to gp-api's
engine or exercise the product services actually called by either arm. The
original judge route refused compliance setup because the workflow spends
money in production, but the judge never runs there. Dev and preview both
use the existing registrar and Peerly mocks.

## Alternatives rejected

- **A separate known-answer suite.** It cannot answer whether the migration
  regresses relative to PMF.
- **A second vendor-mode check in the judge.** It would duplicate the dev and
  preview deployment's vendor configuration in the eval path.
