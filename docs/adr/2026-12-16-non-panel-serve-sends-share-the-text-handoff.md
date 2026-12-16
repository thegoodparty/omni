---
title: Non-panel Serve sends share the text hand-off step machine, one row per send
status: active
decided_by: [agent]
date: 2026-12-16
code: ['#4588']
scope:
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-api/src/outreach/services/outreachTextDelivery.service.ts
  - packages/gp-api/src/outreach/services/s2wPanelWaveSweep.service.ts
supersedes: []
superseded_by:
---

# Non-panel Serve sends share the text hand-off step machine, one row per send

## Decision

Serve texts that are not panel waves (plain texts, polls and poll expansions)
that gp-api sends through the Scale to Win Text API use the same
`OutreachTextHandoff` row and `apiStep` machine as API-built panel waves. A
row is keyed by `(outreachId, sendSeq)`: a poll expansion reuses its outreach
under a higher `sendSeq` and gets its own row. Existing rows are first sends,
which the column default `1` backfills. Panel waves are always first sends, so
their readers ask for `sendSeq: 1` explicitly.

## Context

`2026-11-23-api-panel-waves-progress-on-the-text-handoff.md` said to split the
step columns into a per-vendor table if another API-driven Serve text needed
its own step machine. These sends need the same steps (build, load, check,
watch), not a different machine, so that condition was not triggered. What
they do need is more than one row per outreach, which a unique `outreach_id`
did not allow.

## Alternatives rejected

- **A second table for non-panel sends.** Duplicates the step columns and
  forks the sweep, the overdue alarm and the reply-window readers across two
  tables.
- **Keeping `outreachId` unique and storing expansions on the first row.** One
  row cannot carry two campaigns, two recipient CSVs and two send times.

## Revisit if

A send needs steps the current machine cannot express, or another vendor
drives Serve texts; then split the step columns per vendor.
