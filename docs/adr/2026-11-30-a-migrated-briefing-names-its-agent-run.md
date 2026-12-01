---
title: A migrated briefing names its AgentRun, not a stand-in ExperimentRun
status: active
decided_by: [swain]
date: 2026-11-30
code: ['#4143']
scope:
  - packages/gp-api/src/meetings/**
  - packages/gp-api/prisma/schema/meetingBriefing.prisma
supersedes: []
superseded_by:
---

# A migrated briefing names its AgentRun, not a stand-in ExperimentRun

This is the briefing half of the CAP engine migration (#4143). Its additive
schema — the nullable provenance columns and nullable S3 pointer pairs every
reader already copes with — landed one deploy ahead in the compatibility
release (#4145), per
[`2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md`](2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md).
The one column that belongs to this PR is `UserAgendaUpload.submissionId`, which
that record deliberately left out of the compatibility release for the same
reason: it is an additive nullable column whose readers arrive here.

## Decision

`MeetingBriefing`, `UserAgendaUpload` and `MeetingResourceLocation` carry both
`experimentRunId` and `agentRunId`, and exactly one is set. A run on gp-api's
engine stamps `agentRunId`; a run on the PMF Engine stamps `experimentRunId`.
`MeetingBriefing.experimentRunId` is nullable for that reason.

The alternative — minting a synthetic `ExperimentRun` row for every gp-api run
so the existing NOT NULL column stays honest — was rejected: it makes the PMF
Engine's transport table a write target for a run it never dispatched, and every
reader of that table (the resume sweep, the admin retry, `AdminAgentRunsService`)
would then see rows it cannot act on. Provenance is a column, not a fiction.

A user-supplied agenda is bound to a **submission**, not to its slot row.
`UserAgendaUpload.submissionId` is minted once per finalize and never reused,
while the row itself is upserted on `(office, date)`; that id is what tells the
document a run read apart from the one that replaced it. On gp-api's engine the
row, the run and the binding commit in one transaction, and every product write
is gated on the run still owning its submission — the engine's status cannot be
that gate, because an attempt marks its run `running` again after a product has
superseded it.

The row keeps its S3 pointer pair, but only the engines that publish use it. A
gp-api run stores the artifact in the row's `artifact` JSONB column and writes no
object, so `artifactBucket`/`artifactKey` are null on its rows and every reader
takes the column first, falling back to the object when it is empty. A PMF
Engine run and a seed still publish to S3 and still carry the pointers, which is
why the pair is nullable rather than removed: one read path serves both shapes,
and a native run adds no second store to orphan or drift.

## Context

Migrating `meeting_briefing` off the PMF Engine is one PR, and its rollback is
reverting the list lines in `deploy/agentsOnGpApi.ts`
(`2026-11-25-an-agent-migration-is-one-pr-judged-on-the-pr.md`). A revert that
left the other engine's briefings unreadable would not be a rollback. So every
reader that asks "does this office already have a briefing run" asks both
tables, and a read that writes a row has to know which engine produced it.

`MeetingBriefing.experimentRunId` was NOT NULL and pointed at the only run that
could have produced the row. A gp-api run has no such row to point at.

## Alternatives rejected

- **A synthetic `ExperimentRun` per gp-api run.** Makes a transport table hold
  rows no worker dispatched and no sweep can resume, and pollutes the admin
  surface and the cost analysis that read it.
- **Dropping the provenance column entirely.** The admin briefing view and the
  upload-status read both need to name the run, and the refusal-reason write
  matches on it.
- **A single generic `sourceRunId` with an engine discriminator.** Two columns
  are the foreign keys Postgres can enforce; a discriminator plus an id cannot
  be one.

## Revisit if

The PMF Engine is decommissioned, at which point `experimentRunId` and the
engine column collapse into one.
