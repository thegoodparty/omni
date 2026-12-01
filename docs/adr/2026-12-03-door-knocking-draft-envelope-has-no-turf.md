---
title: A door knocking draft is an envelope with no turf
status: active
decided_by: [agent]
date: 2026-12-03
code: ['#4183']
scope:
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-api/src/doorKnocking/services/doorKnockingCreate.service.ts
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/contracts/src/outreach/OutreachSocial.schema.ts
supersedes: []
superseded_by:
---

# A door knocking draft is an envelope with no turf

## Decision

A paid campaign's saved door knocking draft is a `nativeDoorKnocking`
`Outreach` row with `status: draft`, its flow in `draftState` (the JSON
snapshot of `2026-12-01-draft-state-is-a-json-snapshot.md`, extended to a
third channel), and no `doorKnockingTurfId`. The drawn turfs, the audience
and the talking points live in that snapshot. The CHECK that every
`nativeDoorKnocking` envelope points at a turf
(`outreach_native_door_knocking_turf_check`) is replaced by one that allows
the exception for drafts only
(`outreach_native_door_knocking_turf_or_draft_check`).

Finishing the draft runs the normal create: the anchor turf's
`POST /door-knocking/turfs` (or `serve/turfs`) carries
`sourceDraftOutreachId`, and the draft is deleted in that create's
transaction. A draft is never a campaign anchor, so no turf can join one.

## Context

The turf is what every door knocking read keys on (the rail, the campaign
sibling list, results, the lifecycle writes), so a turfless row is invisible
to all of them by construction. Creating a turf is not free: it resolves and
freezes the audience's doors from the voter file and mints the list. A draft
must spend none of that, because the candidate may change the audience or
never finish.

## Alternatives rejected

- **Create unrouted turfs as the draft.** Freezes doors and mints a list for
  work that may be abandoned, and puts half-built campaigns on the rail and
  in every campaign read.
- **Keep drafts off `Outreach` (browser storage or a separate table).**
  Browser storage does not survive a device change or show in history; a
  separate table would duplicate the history, drawer and expiry plumbing the
  other channels' drafts already share.

## Revisit if

Door knocking ever needs a turf before Create outreach (for example a shared
draft map two staff edit at once). Then the draft becomes real turfs and this
CHECK goes back to strict.
