---
title: A paid text deletes the draft it was built from on the server, at finalize
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4159']
scope:
  - packages/gp-api/src/outreach/services/outreach.service.ts
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx
supersedes: []
superseded_by:
---

# A paid text deletes the draft it was built from on the server, at finalize

## Decision

A Pro text autosaved as a `draft` row is sent as its own `pending_payment` row,
which names the draft in `Outreach.sourceDraftOutreachId`. gp-api links only a
`draft` p2p row of the same campaign, and deletes it in
`finalizeOutreachPurchase` once the send is booked with Peerly. The browser
never deletes it.

## Context

The send is a separate row so a candidate who leaves at checkout keeps their
draft in history. Something then has to remove the draft once the send is
paid for, or history keeps a resumable copy of a text that already went out,
and paying for it again texts the same people twice. A browser call after
payment misses whenever the tab closes, the request fails, or payment settles
through the Stripe webhook alone.

## Alternatives rejected

- **Delete from the browser after payment.** The first build did this, and it
  fails in exactly the cases above, silently.
- **Convert the draft in place, as a reopened draft is.** The candidate can go
  back from review and change the message, and a converted row no longer takes
  those edits. A converted row also drops out of history at checkout.
- **A foreign key from the send to the draft.** The draft is meant to be
  deleted while the send lives on, so a plain id is the honest shape.
