---
title: A social or phone banking draft keeps its flow state as one JSON snapshot
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4178']
scope:
  - packages/gp-api/prisma/schema/outreach.prisma
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/contracts/src/outreach/OutreachSocial.schema.ts
supersedes: []
superseded_by:
---

# A social or phone banking draft keeps its flow state as one JSON snapshot

## Decision

A saved social or phone banking draft stores what its flow needs to reopen
(step, purpose, tone, the message or script, platforms, sheet count, the
caller instructions) in a nullable `Outreach.draftState` JSONB column. The
contracts' `OutreachDraftStateSchema`, a union keyed on `channel`, validates
it on the way in and on every read; a row that fails the read schema reopens
with no state. Only drafts carry it. Finishing the flow writes the real
social or phone banking rows and deletes the draft in the same transaction,
so nothing ever queries or reports on this column.

## Context

The p2p and robocall drafts already map onto real columns and satellites
because their finished rows have the same shape. A social post's satellite
holds generated assets and a phone banking list holds frozen call sheets,
neither of which exists until the flow finishes. Draft fields are a snapshot
of half-finished UI state that changes with the flows, read back whole by
one screen. That is the narrow case rules.mdc Rule 25 leaves for JSON: no
query, no join, no report, and a schema enforced at the boundary.

## Alternatives rejected

- **Columns on `Outreach` per draft field.** About ten nullable columns
  meaningful only on two draft types, each change to a flow needing a
  migration.
- **Draft satellites (`OutreachSocialDraft`, `PhoneBankingDraft`).** Two new
  tables and their cleanup for data that lives only until the flow finishes.
- **Create the real social or phone banking rows early, as drafts.** Phone
  banking freezes its audience into call sheets at create; doing that before
  the official commits would spend lookups and lock a list they may change.

## Revisit if

Anything starts reading draft fields outside the reopening flow (a report,
a reminder, a search). Then those fields earn real columns.
