---
title: The meeting schedule is product content, not a run's artifact
status: active
decided_by: [agent]
date: 2026-12-05
code: ['#4293']
scope:
  - packages/gp-api/src/meetings/**
  - packages/gp-api/prisma/schema/meetingSchedule.prisma
supersedes: []
superseded_by:
---

# The meeting schedule is product content, not a run's artifact

## Decision

An office's meeting schedule lives on its own `MeetingSchedule` row, as the
validated `meeting_schedule` artifact, one per office. Every reader — the
meetings list's RRULE projection, the imminence gate, briefing dispatch and the
scheduled jobs' eligibility — reads that row as its end state. A completed
schedule run on either engine ingests into it through one private upsert, and
`sourceRunId` is a bare string with no foreign key: it records provenance, and
no code may require that run to exist.

The row is the end state. During the rollout it is compared against the latest
completed run on either engine, because a run can finish after the row was
written — on a pod still serving the previous release, or after a failed ingest.
The follow-up runtime PR removes that comparison and reads the row only, once
the deploy backfill has run in every environment.

## Context

The artifact used to exist only on the run that produced it: gp-api's agent on
`agent_run.artifact`, the PMF Engine in S3 with coordinates on
`experiment_run`. `loadLatestScheduleForOrg` therefore double-read both run
tables on every request and took the newer row. That made the product's own
content — the dates an official's meetings list is built from — depend on a run
row outliving the engine that wrote it, and a schedule was the only user-facing
content left in the agent migration with no product side.

Ordering two runs for one office also read across both tables, so a schedule
could only be compared to another by resolving the run it named. The row now
carries the producing run's `createdAt` as `sourceRunCreatedAt`, which is what
orders two ingests. `MeetingBriefing.sourceRunCreatedAt` exists for the same
reason on a briefing slot: the row owns its ordering, so the "only a newer run
replaces a row" rule survives the engine tables going away.

A stored artifact is read through a lenient schema (`StoredMeetingScheduleSchema`)
and only new agent output is held to the strict one. An artifact already
published cannot be re-run, so refusing one over a legacy or extra field would
empty that office's meetings list and its briefings.

## Alternatives rejected

- **Keep the double-read and defer.** The run tables' lifetimes then bound the
  product's content, and `ExperimentRun` had to be retained solely so the
  meetings list kept working.
- **A pointer row instead of the artifact.** Storing bucket/key and reading S3
  on every request would leave the same dependency, one indirection later, and
  the readers that already take a JSONB copy first would get a second shape.
- **A foreign key on `sourceRunId`.** It would refuse the backfill for a run
  whose engine is gone, which is exactly the case the row exists to survive.
- **No fallback, rely on the deploy backfill.** The migration can only
  seed offices whose schedule ran on gp-api's engine, so offices whose schedule
  ran on the PMF Engine, plus anything that finished mid-rollout on a pod
  serving the previous release, have no row until the deploy backfill runs. The
  release workflow runs that backfill as a one-off ECS task before the new
  service rolls, but a task serving the previous release can still finish a
  schedule run after the backfill; the comparison covers that window, and the
  daily briefing cron runs at 07:00 UTC. The comparison costs one extra read per schedule read,
  and it is temporary: the runtime PR deletes it after the backfill.

## Operational steps

1. `release.yml` runs `runDeployBackfills` as a one-off ECS task in each
   environment before the Pulumi rollout, using the new image. The task applies
   the additive migrations and then the backfill, so the final schedule copy
   lands before the new code starts. It records a `deploy_backfill` marker per
   release and is guarded by an advisory lock, so a repeated train is a no-op.
   An unreadable artifact or artifact-store error is logged and left on the
   rollout fallback, so it does not block unrelated hotfixes. The runtime release sets
   `DEPLOY_BACKFILL_REQUIRE_COMPLETE=true`, which turns the same condition into
   a failed rollout before the fallback is removed. The run is idempotent.
2. The follow-up runtime PR deletes the comparison (the run-table candidates
   in `loadLatestScheduleForOrg`, the run-table prongs in `fanOutDailyBriefings`,
   and the `heldSince` null fallback in `publishToSlot`). It is gated on step 1
   having completed in every environment and the deploy logs showing no
   unreadable artifacts left.

Until both are done, an office whose schedule ran on the PMF Engine keeps its
schedule through the comparison, including when its row is older than the run.

## Revisit if

A schedule ever needs to be versioned per office beyond the newest one.
