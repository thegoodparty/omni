---
title: PMF runtime removal needs a compatibility release
status: superseded
decided_by: [agent]
date: 2026-12-06
code: ['#4300', '#4303']
scope:
  - packages/gp-api/src/agentExperiments/**
  - packages/gp-api/src/agents/**
  - packages/gp-api/src/jobs/jobs.registry.ts
  - packages/gp-api/src/deployBackfills/**
  - packages/gp-api/src/meetings/**
  - packages/gp-api/src/campaignStrategy/**
  - packages/gp-api/src/campaigns/campaignTracker/**
  - packages/gp-api/src/raceOpponent/**
  - packages/gp-api/src/ordinances/**
  - packages/gp-api/src/campaigns/tcrCompliance/**
supersedes: []
superseded_by: 2026-12-08-background-agents-return-to-one-queue.md
---

# PMF runtime removal needs a compatibility release

## Decision

Deploy product-side provenance and forward-compatible writers before removing
PMF readers. The compatibility release keeps PMF dispatch and read fallbacks,
but writes the columns, outcomes, and leases that the native-only release will
read. New native work goes to `agentRunCompat` so old workers cannot claim
it; compat still drains legacy work from `agentRun`. The runtime release
requires the serving compatibility image's `:compat` backfill marker, then
runs a strict backfill to catch up anything written while old workers were
still serving.

## Context

During a rolling gp-api deploy, old and new workers consume the same pg-boss
queues and write the same product tables. A runtime-only change can therefore
be executed by an old worker that does not know the new provenance or leases.
That can delete manual campaign rows, duplicate paid runs, or lose compliance
artifacts even when the new code is correct.

## Alternatives rejected

- One runtime-removal deploy. The first version with safe writer semantics must
already be serving before PMF reads disappear.
- A maintenance-window scale-down. It removes the mixed-version window at the
cost of API and worker downtime, and still leaves queued PMF results to drain.

## Revisit if

Product writes no longer need to tolerate overlap with a pre-compat release.