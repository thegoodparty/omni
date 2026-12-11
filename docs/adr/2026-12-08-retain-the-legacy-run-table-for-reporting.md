---
title: gp-api is the only agent engine; keep legacy runs for reporting
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4380']
scope:
  - packages/gp-api/prisma/schema/experimentRun.prisma
  - packages/gp-api/prisma/schema/migrations/20261208210000_retire_experiment_run_hooks/**
  - packages/gp-api/src/agents/**
  - packages/gp-api/src/agentExperiments/**
  - packages/gp-api/deploy/agentsOnGpApi.ts
  - packages/gp-ai/pmf_engine/**
  - packages/gp-ai/broker/**
supersedes:
  - 2026-12-05-the-pmf-engine-is-retired.md
---

# gp-api is the only agent engine; keep legacy runs for reporting

## Decision

Every background agent runs in gp-api. There is no engine switch, no PMF
dispatch, resume or result path, and no dual-engine reader. The judge's run
routes start and read native `AgentRun` rows only. Rollback is a native-only
code revert, not a return to PMF. Do not run or restore the retired PMF
infrastructure.

Keep `experiment_run`, its rows, schema, and existing analytics access for
historical reporting. Application code must not use the table to read or
write runs. Staff history remains in the private archive; product reads use
native runs and the evidence saved on product rows. The
[private archive decision](2026-12-07-historical-agent-runs-live-in-a-private-staff-archive.md)
still applies. Retiring the source's runtime hooks does not change either
store's data or access.

The product-side `meeting_schedule` table remains the source of truth for
meeting schedules. Keep the S3 artifact and input buckets.

## Alternatives rejected

- Drop the source table and retain only the private staff archive. This would
  remove the existing reporting source or require exposing private staff data.
- Keep dual-engine readers or idle PMF infrastructure for rollback. This
  preserves a second execution path without a supported rollback target.
- Backfill all legacy runs into `AgentRun`. Native runs do not represent all
  historical metadata, and product content already lives on product rows.
