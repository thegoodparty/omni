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

## Context

The send scrub (`findOptedOutPersonIds`, used by the Peerly phone-list build)
already reads opted-out text rows org-wide, whatever wrote them. Writing the
same row means a hand-added person is scrubbed from the next send with no new
read path, and a STOP and a hand add show up the same everywhere: the person
record's opted-out chip, the list, the scrub.

## Alternatives rejected

- A separate opt-out list table. Every reader of opt-outs (scrub, chip,
  outcome filters) would need to read two sources and agree on them.

## Revisit if

Candidates need to take someone off the list, which this row cannot express
without a second, later row that un-opts them.
