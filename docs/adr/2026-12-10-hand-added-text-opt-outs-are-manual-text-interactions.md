---
title: Hand-added text opt-outs are manual opted-out text interactions
status: active
decided_by: [bryclevgp]
date: 2026-12-10
code: ['#4454']
scope:
  - packages/gp-api/src/contacts/contactInteractions.controller.ts
  - packages/gp-api/src/contacts/services/textOptOutList.service.ts
  - packages/gp-api/src/contactInteraction/services/contactInteractionText.service.ts
  - packages/gp-api/src/vendors/peerly/services/p2pPhoneListUpload.service.ts
supersedes: []
superseded_by:
---

# Hand-added text opt-outs are manual opted-out text interactions

## Decision

A candidate adds someone to their texting opt-out list by writing the same
row a STOP writes: a manual `ContactInteractionText` with `optedOutAt` set,
through `POST /v1/contacts/:personId/interactions`. The list itself
(`GET /v1/contacts/opt-outs`) reads every person with an opted-out text row
in the org. Adding is one-way: there is no remove.

A STOP opts out the number, not only the person, so a hand-added row also
stores the person's cell (`phone`) at the time it is logged. Every number
scrub reads it: `findOptedOutPhones` (the Serve delivery scrub), the Win
Peerly build, which drops anyone whose cell is in that set, and the text
audience count, which excludes those numbers.

## Context

The send scrub (`findOptedOutPersonIds`, used by the Peerly phone-list build)
already reads opted-out text rows org-wide, whatever wrote them. Writing the
same row means a hand-added person is scrubbed from the next send, and a STOP
and a hand add show up the same everywhere: the person record's opted-out
chip, the list, the scrub. A STOP row finds its number through the send it
answered; a manual row has no send, so it carries the number itself. Without
it, a second voter record sharing that cell would still be texted.

## Alternatives rejected

- A separate opt-out list table. Every reader of opt-outs (scrub, chip,
  outcome filters) would need to read two sources and agree on them.

## Revisit if

Candidates need to take someone off the list, which this row cannot express
without a second, later row that un-opts them.
