---
title: A user-supplied agenda run names its submission, not its slot or its run id
status: active
decided_by: [agent]
date: 2026-12-03
code: ['#4283']
scope:
  - packages/gp-api/src/meetings/services/meetingBriefings.service.ts
  - packages/gp-api/src/meetings/services/userAgendaUpload.service.ts
  - packages/gp-api/prisma/schema/userAgendaUpload.prisma
---

# A user-supplied agenda run names its submission, not its slot or its run id

## Decision

`UserAgendaUpload.submissionId` is minted once per finalize, written on the row,
and carried in the native run's input. A row belongs to a run when the two ids
match. A row with no `submissionId` — an older row, and every PMF Engine row —
still matches by run id, so that engine's behaviour is unchanged.

Publication stays fenced on the run's own `createdAt` against the run the
briefing row currently names, read and written in one transaction under
`pg_advisory_xact_lock(hashtext('briefing-slot:<office>:<date>'))`. A run older
than the one that produced the row it would replace publishes nothing, refuses
nothing, and moves no agenda hint; it records
`superseded_by_newer_run:<date>` on its own upload row so the page has a
terminal state to show.

## Context

Three identities were tried and two of them fail. The slot is the row's unique
key, so a re-submission rewrites it underneath a run that has not finished: the
new run would read the new document and the old run's artifact would be
attributed to it. The run id is what main uses, and it fails on gp-api's engine
in a way it cannot fail on the PMF Engine: `AgentsService.supersede` retires a
run whose manifest `shapeHash` changed and starts a successor from the same
input, so after any prompt or schema change the row names the retired run and
the successor's artifact fails shut. "Latest run wins" is the third option and
is worse than either, because it lets a superseded run publish over a
replacement.

A submission is the identity the product actually has: one press of Finalize is
one submission, it outlives the run that reads it, and a successor inherits it
because the successor is created from the same input.

The column is additive and nullable with its index, which
[`2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md`](2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md)
reserved for exactly this PR: the briefing's writes are already fenced on the
run that owns the slot, so it can land here with no hazard, and a release that
knows nothing of the column still serves.

## Alternatives rejected

- **The exact run id only.** Fails shut on the routine shape-change successor,
  leaving the official on "Finishing up" with nothing to publish.
- **The newest run wins.** Cannot be made safe: a superseded run's artifact is
  stale by definition, and nothing in it says so.
- **The upload row's `updatedAt` as a generation counter.** It moves for reasons
  that are not submissions, and comparing clocks is the fence this record
  already replaces with a run's own `createdAt`.
- **A separate submissions table.** One more join on the read path for a value
  that is already a column on the row it identifies.

## Revisit if

A submission can be resumed or replayed under a different meeting date, which
would make the row's `(office, date)` key the wrong home for it.
