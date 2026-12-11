---
title: The PMF Engine is retired and gp-api's agents are the only engine
status: superseded
decided_by: [swain]
date: 2026-12-05
code: ['#4267']
scope:
  - packages/gp-api/src/agents/**
  - packages/gp-api/src/agentExperiments/**
  - packages/gp-api/deploy/agentsOnGpApi.ts
  - packages/gp-ai/pmf_engine/**
  - packages/gp-ai/broker/**
supersedes:
  - 2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md
  - 2026-11-19-the-judge-reaches-agents-only-through-a-base-url.md
superseded_by: 2026-12-08-retain-the-legacy-run-table-for-reporting.md
---

# The PMF Engine is retired and gp-api's agents are the only engine

## Decision

Every background agent runs in gp-api. There is no engine switch, no PMF
dispatch, resume or result path, and no dual-engine reader. The judge's run
routes start and read native `AgentRun` rows only. Rollback is a normal code
revert, not a move back to another engine.

`experiment_run` becomes read-only history until a final migration drops it.
The one user-facing artifact whose only pointer lived there, the meeting
schedule, moves to a product-side `meeting_schedule` table first. The S3
artifact and input buckets are retained. PMF infrastructure is torn down after
the native-only code is deployed and the old runs are drained.

## Context

#4267 moved the last background agent. The two-way readers and the engine list
existed only to make a migration revert safe; now they keep a second engine's
dispatch, resume sweep and result consumers alive and block the infrastructure
teardown. A revert has no PMF engine to return to, so preserving that rollback
mechanism has no value.

## Alternatives rejected

- **Keep dual-engine readers until `experiment_run` is dropped.** Leaves the
  dispatch and resume paths in place and prevents tearing down the PMF
  infrastructure first.
- **Backfill all `ExperimentRun` rows into `AgentRun`.** The shapes do not
  match: the PMF row's S3 pointers, cost, stage and resume fields have no
  native equivalent, and product content already lives on product rows. The
  scoped schedule backfill plus an export for staff history preserves what is
  actually read.
- **Keep the PMF infrastructure idle as a rollback.** Pays for a second engine
  and leaves the old security and operational surface in place for a rollback
  that would need the old code as well.

## Revisit if

A future agent needs to run outside gp-api, which would be a new architecture
decision rather than a revival of this one.
