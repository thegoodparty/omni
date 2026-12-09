---
title: Keep the legacy run table for historical reporting
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4380']
scope:
  - packages/gp-api/prisma/schema/experimentRun.prisma
  - packages/gp-api/prisma/schema/migrations/20261208210000_retire_experiment_run_hooks/**
supersedes:
  - 2026-12-05-the-pmf-engine-is-retired.md
---

# Keep the legacy run table for historical reporting

## Decision

Keep `experiment_run`, its rows, schema, and existing analytics access for
historical reporting. Application code must not use the table to read or
write runs. Staff history remains in the private archive; product reads use
native runs and the evidence saved on product rows.

This supersedes only the planned source-table drop. The PMF Engine remains
retired, and gp-api remains the sole engine for background agents. The
[private archive decision](2026-12-07-historical-agent-runs-live-in-a-private-staff-archive.md)
still applies. Retiring the source's runtime hooks does not change either
store's data or access.

## Alternatives rejected

- Drop the source table and retain only the private staff archive. This would
  remove the existing reporting source or require exposing private staff data.
