---
title: A resident's civics identity is its own column, never `User.personId`
status: active
decided_by: [agent]
date: 2026-12-12
code: ['#4502']
scope:
  - packages/gp-api/prisma/schema/user.prisma
  - packages/gp-api/prisma/schema/residentProfile.prisma
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
supersedes: []
superseded_by:
---

# A resident's civics identity is its own column, never `User.personId`

## Decision

A resident's address is stored on a new `ResidentProfile` row (1:1 with `User`),
and the civics Person a later match resolves it to is written to a new
`User.residentPersonId` column. `User.personId` is untouched.

That later match exists now: `POST /v1/resident-join/match` (see 2026-12-12,
"A resident's match runs inline, shows one candidate, and never blocks
onboarding") writes `residentPersonId`. It writes it on ONE answer: an explicit
reject of a candidate the resident was shown ("that's not me"), which mints
them a uuid v7 of their own under the write-once guard. Confirming is refused
until a second channel can corroborate it
(`2026-12-13-confirm-needs-a-second-channel`); a first run that finds nobody
now mints too (`2026-12-17-a-nobody-match-mints-the-residents-own-id`). The column is on `User`, so it is one identity across
every office the resident joined, and once it is recorded a second office reads
`settled` instead of asking again.

`User.personId` is the election-api `gp_candidate_id` of the **officeholder or
candidate the account is**. It is written only by the data team's reverse-ETL
("the data team's entity resolution mints a Person and reverse-ETL sets it
here", per the schema's own comment). `residentPersonId` is the Person the same
human is **as a resident of somebody else's district**. A person who holds an
office can also be a resident of another one, and a resident who later runs for
office becomes both.

## Context

Residents now sign up for an office's civic panel through `/join/<officeSlug>`
(2026-12-10 record). The next step in that stack is matching the address they
give against the voter file, which mints or finds a civics Person for them.

The schema already had one `@unique` person column on `user`, so the obvious
shortcut was to reuse it. That would have put two different facts in one place:
an identity the data team owns and only its pipeline writes, and an identity
this app's matching would derive. A resident's match overwriting the
candidate id of an account that is also an official is silent and would take a
data-team reconciliation to notice.

The address itself is stored as its components (`addressLine1`, optional
`addressLine2`, `city`, `state`, `zip`) plus an optional `googlePlaceId`, not as
the formatted `formatted_address` string Google Places returns. Every later
reader — matching, district resolution — needs the parts, and a formatted line
would have to be re-parsed with all the ambiguity that implies.

## Alternatives rejected

- **Reuse `User.personId`.** Two writers, one column, on data the data team
  owns. See above.
- **A `processedAddress`-style string on the profile.** Re-parsing a formatted
  address is exactly the ambiguity the components avoid, and it cannot represent
  a hand-typed address and a Places suggestion differently.
- **Key the profile to the membership instead of the user.** One row per
  `(office, user)` would re-ask a resident for the same address on every panel
  they join, when the address is a fact about the person. Consent is the part
  that belongs to an office, and it moved there instead — see
  `2026-12-12-resident-address-per-user-consent-per-office.md`.

## Revisit if

Matching turns out to need more than one resolved Person per account (for
example, a district history), which `residentPersonId`'s `@unique` would
forbid; or the address needs to be kept as originally typed alongside its
normalized components.
