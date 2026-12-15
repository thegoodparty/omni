---
title: A Serve text records the day it went out in its own column
status: active
decided_by: [bryclevgp, agent]
date: 2026-12-15
code: ['#4569']
scope:
  - packages/gp-api/src/outreach/services/outreachSendDate.service.ts
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-admin/src/app/dashboard/outreach-results/**
supersedes: []
superseded_by:
---

# A Serve text records the day it went out in its own column

## Decision

Staff can correct the day a Serve text went out from gp-admin's results
page (bryclevgp's call). The day lives in `Outreach.sentOn` (yyyy-MM-dd,
Eastern), and every surface that dates a Serve text reads it ahead of
`scheduledLocalDate` and the first reply. `scheduledLocalDate` keeps the
day the official picked. The results upload fills `sentOn` from the
file's earliest outbound row, only ever moving it earlier and never over a
day staff set. `sendDateCorrectedAt`, `sendDateCorrectedBy` and
`sendDateCorrectedFrom` record staff's change, and a priority text's
undrawn follow-up moves with it while its draw is not due (agent's calls).
A send handed to Scale to Win through its API already has its start
recorded on the hand-off (`sentAt`); that day is shown read-only and
neither staff nor an upload overrides it.

## Context

Fulfilment texts by hand through the vendor and can send days before the
scheduled day; nothing reports the real day back except the results file.
A Serve text has no other send column (`date` is null;
`OutreachTextHandoff.sentAt` exists only for civic panel waves).

## Alternatives rejected

- Overwriting `scheduledLocalDate`: it is the schedule the official chose
  and the send job and its review read, and an overwrite loses whether the
  day was planned or observed, which the upload's fill needs to know.
- Leaving the follow-up where it was: it is set ten business days after the
  first send so its replies are in, and the daily draw keys on its date.
- Moving a follow-up whose draw is due: the schedule may already have
  queued the draw, so it is left alone.

## Revisit if

A vendor integration reports the real send time, which would then write
`sentOn` instead of staff or the upload.
