---
title: A migration's additive schema lands in a compatibility release one deploy ahead of the agent
status: active
decided_by: [swain]
date: 2026-12-01
code: ['#4145']
scope:
  - packages/gp-api/prisma/schema/migrations/**
  - packages/gp-api/src/agents/**
supersedes: []
superseded_by:
---

# A migration's additive schema lands in a compatibility release one deploy ahead of the agent

## Decision

An agent migration's schema goes in a release of its own, merged before the
migration PR and carrying no switch: the nullable provenance columns
(`OrdinanceCodeRecord.agentRunId`, `MeetingBriefing.agentRunId`,
`UserAgendaUpload.agentRunId`, `MeetingResourceLocation.agentRunId`), the
nullable S3 pointer pairs on `ordinance_code_record` and `meeting_briefing`, and
every reader that already copes with either shape — the artifact `Json` column
first, the object as fallback. No engine list changes and no new writer. Both
agents stay off in every environment.

`prisma migrate deploy` runs when each task boots
(`deploy/docker-entrypoint.sh`), and ECS keeps the previous release's tasks
serving until the new ones are healthy, then drains them for 120s. So for minutes
the release before this one runs against the new schema — and a migration PR
that arrives with its readers and writers in the earliest possible deploy does
not have that property, because the old tasks are the only code serving while
this deploy starts. Landing the additive half alone makes the migration PR purely
code: the columns exist, the readers cope with either shape, and the deploy has
no schema change to interleave with old tasks.

**Not in this release:** `UserAgendaUpload.submissionId` and the run-ownership
gate that reads it belong to the briefing migration PR. It is an additive
nullable column with its index, and the briefing's product writes are already
fenced on the run that owns the slot row, so it can land there with no hazard.

## Context

Two migration PRs — ordinance sourcing and meeting briefings — each carried the
schema change their readers needed, and review found the hazard on both. The
window between `migrate deploy` on the first new task and the last old task
draining is one in which the previous release is the only code serving, and a
reader written for the new shape (`artifactBucket: null`, an `experimentRunId`
that is null with an `agentRunId` set) was not the code that release was running.
A rollback has the same shape in reverse. Once a native writer is live, do not
roll back to an image older than this compatibility release. To switch either
agent back under the migration ADR, revert its engine-list entries.

A `DROP NOT NULL` and a nullable additive column are already safe for the old
release, so the schema can ship alone. What cannot ship alone is a writer that
relies on other code being deployed first, and there is none here: the legacy
writers are untouched, and nothing writes `agentRunId` until the agent migration
lands.

## Alternatives rejected

- **The whole migration, schema included, in one PR.** The old release's window
  against the new schema is the one thing that PR cannot prove, and a rollback
  would carry a schema change.
- **A backfill migration.** Nothing to backfill: the new columns are null on
  every existing row by definition.
- **A `NOT NULL` column with a default.** Fakes a provenance value on the one
  column whose meaning is "which run produced this".
- **Ship the readers separately from the schema.** The readers are the half that
  must run before anything writes the new shape, and they are ordinary code.

## Revisit if

A migration needs a destructive change (a drop, a rename, a `NOT NULL`), which
still belongs one deploy after the code stops using the column, or a migration's
readers cannot read the old shape at all.
