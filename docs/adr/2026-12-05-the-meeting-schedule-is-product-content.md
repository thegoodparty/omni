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
scheduled jobs' eligibility — reads that row and nothing else. A completed
schedule run ingests into it through one private upsert, and `sourceRunId` is a
bare string with no foreign key: it records provenance, and no code may require
that run to exist.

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

## Operational steps

`release.yml` runs the deploy backfill as a one-off ECS task before the Pulumi
rollout in each environment, using this release's image. The task applies the
additive migrations and then the backfill, so an office whose last schedule ran
on the PMF Engine has its row before the new code starts. A `deploy_backfill`
marker per release and an advisory lock make a repeated train a no-op. An
unreadable artifact or artifact-store error is logged and left on the rollout
fallback in #4293's train, so one bad historical object cannot block unrelated
hotfixes. This release sets `DEPLOY_BACKFILL_REQUIRE_COMPLETE=true`, which turns
the same condition into a failed rollout: it is the last release that can rely
on the fallback, so it must not remove the fallback with a schedule still
unread. Nothing in the product reads a run table to find a schedule.

## Revisit if

A schedule ever needs to be versioned per office beyond the newest one.
