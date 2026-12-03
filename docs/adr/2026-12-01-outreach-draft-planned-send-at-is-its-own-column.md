---
title: A saved draft's planned send time is its own column, never the send date
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4153']
scope:
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/gp-api/prisma/schema/outreach.prisma
supersedes: []
superseded_by:
---

# A saved draft's planned send time is its own column, never the send date

## Decision

A paid candidate's saved text or robocall draft records when they plan to send
it in `Outreach.plannedSendAt` (`planned_send_at`). The draft never sets
`date`. The flow copies the planned time into the send's own date when the
candidate resumes and schedules it.

## Context

Paid campaigns now save drafts ahead of time, with a planned day the history
shows. `Outreach.date` is the send's instant, and the robocall send, hold
placement, hold failure, overdue and P2P reconcile sweeps select rows by
`date`. Some filter on status, some on a satellite's settle state, some on
neither. A draft row carrying `date` would depend on every one of those
filters, today's and future ones, excluding drafts.

## Alternatives rejected

- **Write the planned time to `date`, as an email draft does.** Email's sweeps
  all filter on status, but the p2p and robocall ones do not uniformly. Making
  it safe means auditing every reader of `date` now and on every new sweep.
- **Keep the planned time only in the browser.** It would not survive leaving
  the flow, which is the point of a saved draft, and the history could not show
  it.

## Revisit if

Email drafts move onto the shared draft routes: then decide whether email
keeps writing `date` on a draft or moves to this column.
