---
title: A resident match mints the resident's own id on any answer, including nobody to show
status: active
decided_by: [swain]
date: 2026-12-17
code: ['#4624']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
supersedes: []
superseded_by:
---

# A resident match mints the resident's own id on any answer, including nobody to show

## Decision

`POST /v1/resident-join/match` writes `User.residentPersonId` when the match
finds nobody to show, exactly as an explicit reject does: it mints a uuid v7
and records it under the same write-once guard. "Nobody to show" is an ending,
not a retry.

The other rule of that record still stands: confirming is off.
`decision: 'confirm'` is refused with a 400 and `confirmable` is always
`false`, because every field the gate could check is typed by the resident
themselves and binding a write-once `@unique` column on a claim would let
anyone take a stranger's voter record permanently. That turns back on only
with a second channel that can corroborate the answer.

## Context

ADR `2026-12-13-confirm-needs-a-second-channel` also decided that a first run
finding nobody writes nothing (that clause is the one this record replaces):
the resident was never shown a candidate, so no answer was given and a later
visit retries the match. That left a resident who
had signed up, given their name and address and consented with no person at
all — nothing in the product could record who they are, and the office could
not reach them. Swain: the mint should happen whenever the match concludes, not
only on a reject.

A "nobody" is not the absence of an input: the resident's name and address were
supplied, and the file simply holds nobody worth offering.

## Alternatives rejected

- **Write nothing and retry on a later visit** (the previous decision). Leaves
  the resident with no person id indefinitely; nothing can find or record them.
- **Mint on mount, before the match runs.** Writes an id before any answer at
  all; the resident could correct a typo and match a real person afterwards,
  and the write-once column would lock both.

## Revisit if

A second corroboration channel (a verified phone or code) changes what a
confirm may write, or the mint starts being used for something other than
recording the resident's own identity.
