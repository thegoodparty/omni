---
title: A resident's confirm binds only on the unique name match and the Clerk-verified phone
status: active
decided_by: [agent]
date: 2026-12-18
code: ['#4679']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: ['2026-12-13-confirm-needs-a-second-channel.md']
superseded_by:
---

# A resident's confirm binds only on the unique name match and the Clerk-verified phone

## Decision

`POST /v1/resident-join/match` takes `decision: 'confirm'` when, and only
when, the candidate the offer logic would show is the unique name match, its
first name is not a typo, and the resident's Clerk-verified phone agrees with
the voter file's number for that candidate. `confirmable` reports exactly that
gate, and the outcome is unchanged: `verified` for a decided candidate with a
hard identifier agreeing, else `needs_confirmation`.

The phone is normalized to the L2 shape (`(xxx) xxx-xxxx`) before it goes into
the statement, because the statement compares the row's `cell` directly against
`VoterTelephones_CellPhoneFormatted`; a Clerk E.164 value would never agree.
A phone without a verification stamp sends `null`, so a typed number proves
nothing.

Confirm re-runs the match from the caller's own stored name, address and
verified phone. The request carries no candidate id and no phone, so nothing in
the body can name who to bind. On success the candidate's real person id is
written to the write-once `User.residentPersonId` and the response answers
`settled` with that id; a confirm whose gate does not hold is a 400, and a read
we could not finish stays `unavailable` with nothing written.

## Context

`2026-12-13-confirm-needs-a-second-channel.md` refused confirming because every
field the gate would check was typed by the resident: a name and an address
anyone can type off the voter file. `User.phoneVerifiedAt` now exists —
`2026-12-18-resident-phone-verified-with-clerk.md` writes it from Clerk's
verified primary — and that is the second channel the earlier record named as
its unlock. The gate is narrower than the offer: a name-and-address agreement
still binds nothing, because the address is typed into a profile field.

## Alternatives rejected

- **Confirm on name plus typed address.** The address is a form field anyone
  can fill in for someone else, so it corroborates nothing the name did not
  already.
- **Confirm on a verified phone that need not agree with the file.** That proves
  the resident has some phone, not that it is the voter's; a random verified
  number would bind a stranger.
- **Trust a candidate id or phone from the request body.** The client would be
  choosing whose voter record a write-once `@unique` column points at, and could
  point it at anyone.

## Revisit if

The resident path starts accepting a code gp-api itself sends and verifies, or
the address ever comes from a verified source rather than a form field.
