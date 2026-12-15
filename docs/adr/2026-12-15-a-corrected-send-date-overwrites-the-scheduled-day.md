---
title: A Serve text's corrected send date overwrites scheduledLocalDate
status: active
decided_by: [bryclevgp, agent]
date: 2026-12-15
code: ['#PR']
scope:
  - packages/gp-api/src/outreach/services/outreachSendDate.service.ts
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-admin/src/app/dashboard/outreach-results/**
supersedes: []
superseded_by:
---

# A Serve text's corrected send date overwrites scheduledLocalDate

## Decision

Staff can correct the day a Serve text went out from gp-admin's results
page (bryclevgp's call). The corrected day is written to
`Outreach.scheduledLocalDate`, with `sendDateCorrectedAt`, `sendDateCorrectedBy`
and `sendDateCorrectedFrom` beside it as the audit, and a priority text's
undrawn follow-up moves with it while its draw is not due (agent's call).
Every surface already dates a Serve text by `scheduledLocalDate`, or by its
first reply when that is earlier, so one write moves them all.

## Context

Fulfilment texts by hand through the vendor and can send days before the
scheduled day; nothing reports the real day back. The rows, the contact
feed, the chat's cards, the priority flow, the report back and
`outreachHasGoneOut` all read `scheduledLocalDate`. A Serve text has no
other send column (`date` is null; `OutreachTextHandoff.sentAt` exists only
for civic panel waves).

## Alternatives rejected

- A separate `sentOn` column read before `scheduledLocalDate`: a second
  notion of the send date that every reader, present and future, would have
  to remember to prefer. Missing one reader is the bug being fixed.
- Leaving the follow-up where it was: it is set ten business days after the
  first send so its replies are in, and the daily draw keys on its date.
- Moving a follow-up whose draw is due: the schedule may already have
  queued the draw, so it is left alone.

## Revisit if

A vendor integration reports the real send time, which would then write the
day instead of staff.
