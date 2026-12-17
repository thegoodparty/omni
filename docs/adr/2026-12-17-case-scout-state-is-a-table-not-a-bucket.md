---
title: The case scout keeps its night state in gp-api's Postgres, not an S3 bucket
status: active
decided_by: [swain]
date: 2026-12-17
code: ['#4650']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-ai/infrastructure/**
  - packages/gp-api/deploy/index.ts
supersedes: []
superseded_by:
---

# The case scout keeps its night state in gp-api's Postgres, not an S3 bucket

## Decision

The nightly case scout's state lives in gp-api's own database:
`case_scout_night`, one row per UTC night, and `case_scout_session`, one row
per scored session of that night. The night row's existence claims the night
(replacing `claims/<runId>`), and its columns hold the manifest, the bundle,
the record, the exact handoff bytes, the delivery time and status, and the
marker the night moved. The session rows hold each session's score and its
ledger line; history lookups (duplicates, rejections, the nightly merge-share
cap) read those rows instead of monthly JSONL files.

The `case-scout-<env>` S3 buckets and their gp-api task-role grants go. Nothing
from the bucket was copied.

## Context

gp-api and the scout both run on gp-api's Postgres, so the bucket was a
second store with its own S3 client, three pages of key layout, create-only
If-None-Match semantics by hand, a list-and-read to sum a night's scores, and
a read-modify-write for the ledger. The scout is now entirely in gp-api
(`2026-11-19-case-scout-hands-off-to-delegate.md`), so the bucket served no
other reader.

## Alternatives rejected

- **Keep the bucket and add a table.** Two stores for the same night, the
  same consistency problems and the same grant on the task role.
- **One table with JSONB for everything.** Scores are written by four
  concurrent jobs and the history is queried by conversation, agent and case,
  so typed columns per session are the honest shape (rules.mdc Rule 25); the
  manifest, bundle and record are document-shaped and stay validated JSONB.
- **Keep the ledger and the marker as separate tables.** They are per-session
  and per-night rows of the same night, and joining them to the night costs
  nothing.

## Revisit if

Another process outside gp-api needs the scout's state, or the night rows grow
past what a table wants to keep (e.g. a long retention of held drafts).
