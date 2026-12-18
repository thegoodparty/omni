---
title: A resident's phone is verified by Clerk and read server-side, never typed into the request
status: active
decided_by: [agent]
date: 2026-12-18
code: ['#4679']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: []
superseded_by:
---

# A resident's phone is verified by Clerk and read server-side, never typed into the request

## Decision

The resident verifies a phone number with Clerk on an account that is already
signed in. `POST /v1/resident-join/phone` (same resident gate as the profile
write, uncached) reads Clerk's `primaryPhoneNumber` and requires its
verification status to be `verified`; only then does the server write
`User.phone` and `User.phoneVerifiedAt`. The request body carries no phone: the
contract is `{ officeSlug }` and a phone sent alongside is stripped.

`GET /v1/resident-join/profile` returns `phone` — `{ number, verifiedAt }` when
a verified number is recorded, null otherwise. A number typed at sign-up has no
verified stamp and reads as null. The phone is one fact about the person, on
`User`, shared by every office they join.

`decision: 'confirm'` on the match route stays refused with a 400 in this PR.
Turning it on against the verified number is a follow-up.

## Context

`docs/adr/2026-12-13-confirm-needs-a-second-channel.md` refuses a confirming
answer because every field it would check is typed by the resident. A verified
phone is the second channel that record names as its unlock, and it has to be a
number the resident does not simply type into gp-api: the sign-up form
(`/sign-up/phone`) collects a number through Clerk `unsafeMetadata`, which is
writable by the client and proves nothing.

Clerk already owns SMS verification, so letting Clerk verify on the signed-in
account and having the server read the verified primary back keeps the proof on
the vendor's side. The server-side read — not a 2xx from the client — is what
stamps `phoneVerifiedAt`.

## Alternatives rejected

- **Collect an unverified phone in the resident request.** That is the
  `/sign-up/phone` step over again: a typed number is not corroboration, and
  accepting it would let the confirm gate bind `User.residentPersonId` on a
  claim nobody verified.
- **A bespoke SMS vendor and code flow for the resident step.** Clerk already
  verifies phone numbers on the account the resident is signed into; a second
  code pipeline and vendor would duplicate that and add secrets and state.
- **Accept phone agreement on a typed number.** "The number matches the voter
  file" is only evidence if the number is the resident's; an unverified match
  can be typed by anyone who knows a voter's name and street.

## Revisit if

`confirm` is enabled against the verified number, or the resident path starts
accepting a code gp-api itself sends rather than one Clerk verified.
