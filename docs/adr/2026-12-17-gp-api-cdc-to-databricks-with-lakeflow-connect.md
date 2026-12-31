---
title: gp-api reaches Databricks by Lakeflow Connect CDC instead of Airbyte
status: active
decided_by: [dan]
date: 2026-12-17
code: ['#4084', '#4089', '#4122', '#4467', '#4468']
scope:
  - packages/gp-api/deploy/components/databricks-replication.ts
  - packages/gp-api/deploy/databricks/lakeflow/**
  - packages/gp-api/scripts/check-databricks-lakeflow.sql
supersedes: []
superseded_by:
---

# gp-api reaches Databricks by Lakeflow Connect CDC instead of Airbyte

## Decision

One Databricks Lakeflow Connect integrated CDC pipeline per environment reads a logical replication slot on the Aurora writer and keeps `raw.gp_api` (prod) and `raw.gp_api_dev` (dev) in step with schema `public`. dbt reads that copy. Airbyte's gp-api connection is retired.

- The publication is `FOR TABLES IN SCHEMA public`, so new tables need no change anywhere.
- Every column is loaded. Exposure is decided in dbt: staging views list their columns, and source tags mask sensitive ones. `raw` is readable only by raw's roles.
- The pipeline runs on serverless compute, through an internet-facing NLB that admits only Databricks' serverless ranges and forwards to the writer's IP. A Lambda keeps that IP current.
- `aurora.enhanced_logical_replication` stays off, and `REPLICA IDENTITY` stays `DEFAULT`, with the pipeline's partial row update mode.

Runbook: `packages/gp-api/deploy/databricks/lakeflow/README.md`.

## Context

Airbyte's gp-api ingest stopped on 2026-11-17, and we no longer trusted Airbyte with users' data after its security incidents. Airbyte also ran in batches.

## Alternatives rejected

- **Reuse the federation NLB.** It forwards to RDS Proxy, which does not support the replication protocol.
- **Publication column lists and column grants to keep secrets out in Postgres.** They needed event triggers on every `ALTER TABLE` and a sync function that locked every table. Dropped for `exclude_columns` in the pipeline, which was later dropped too, once gp-api stopped storing password hashes and reset tokens.
- **Enhanced logical replication.** It writes every column to WAL on every update, which is costly on `campaign`, `website` and `user`.
- **Classic compute over the VPC peering.** It would remove the public NLB, but needs a sized cluster and a policy. Can be revisited without a new slot.

## Revisit if

- Lag of a few minutes is too slow for a reader. Federation stays for gp-api's people reads for this reason.
- Lakeflow's handling of added columns (a restart and a full table reload) becomes a problem on a large table. A change-event stream (Debezium into an append-only table) is the alternative.
