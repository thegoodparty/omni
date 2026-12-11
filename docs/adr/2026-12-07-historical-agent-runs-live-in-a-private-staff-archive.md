---
title: Historical agent runs live in a private staff archive
status: active
decided_by: [agent]
date: 2026-12-07
code: ['#4316']
scope:
  - packages/gp-api/src/admin/agentRuns/**
  - packages/gp-api/src/deployBackfills/**
  - packages/gp-api/prisma/schema/migrations/20261207160000_preserve_legacy_run_history/**
supersedes: []
superseded_by:
---

# Historical agent runs live in a private staff archive

## Decision

Keep a one-time relational snapshot of historical runs in a private Postgres
schema, with their original IDs, params, S3 pointers and organization cascade.
Existing staff access rules and S3 object reads do not change. Databricks
cannot read or replicate the archive. Product checks use bounded evidence on
the corresponding organization, agenda upload, campaign or filing, not the
archive. Neither snapshot can own execution.

Only take the snapshot from a strict deploy backfill after the verified serving
image has passed cutover. Record the preservation marker atomically with the
snapshot. Verify the copy before switching readers and deploy the reader-free
app before dropping its old source.

## Alternatives rejected

- Copy to native run rows. This conflates staff history with working agent
  state and cannot store PMF metadata faithfully.
- Export unindexed objects. Staff need the organization, type, status and
  date filters, lookup by run ID, and artifact and transcript access under
  their existing permissions.
- Create a public archive table. The public schema is in the schema-wide
  Lakeflow publication even if the table's SELECT grant is revoked.
