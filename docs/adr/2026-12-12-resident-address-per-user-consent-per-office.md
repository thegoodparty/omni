---
title: A resident's address is per user, their consent is per office
status: superseded
decided_by: [swain]
date: 2026-12-12
code: ['#4502']
scope:
  - packages/gp-api/prisma/schema/residentProfile.prisma
  - packages/gp-api/prisma/schema/organizationMembership.prisma
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/resident/**
supersedes: []
superseded_by: 2026-12-15-resident-membership-lives-on-the-civic-panel.md
---

# A resident's address is per user, their consent is per office

## Decision

A resident's **address** is one fact about the person and lives once, on
`ResidentProfile` (`@unique` on `userId`), reused for every office they join.

A resident's **consent** is an agreement with one specific office and lives on
that office's `OrganizationMembership` row, already unique on
`(organizationSlug, userId)`: `consentVersion` and `consentAcceptedAt`, both
nullable. `consent_accepted_at IS NOT NULL` is the test for "this office holds
its own consent". The onboarding step's gate is therefore consent for the office
being joined, not "does a profile exist".

Each is stored once, never copied: consent is not mirrored onto the profile, and
the address is not copied onto the membership.

## Context

The address and consent first shipped on one `ResidentProfile` row per user
(2026-12-12 record). The consent copy agrees to share an address "with the
office I joined" and to hear from that office by email and text — an agreement
with a specific office. A resident can hold panel memberships on more than one.

So a resident who joined office A, finished setup, and then joined office B
passed B's `resident` membership check, and the profile read returned A's
profile. The setup page read a non-null profile as "already answered", sent them
to B's shell, and B never collected its own consent. Reaching the form for B
anyway upserted by `userId`, which re-stamped `consentAcceptedAt` and destroyed
the evidence of when they agreed to A.

The address is not the problem: re-asking it on every panel is what the earlier
record rightly rejected, and it is a fact about the person either way. That
record's decision on `User.residentPersonId` and on storing address components
is unchanged; this narrows its `ResidentProfile` to the address alone.

## Alternatives rejected

- **Move the profile to one row per `(office, user)`.** Re-asks the same person
  for the same address on every panel, and still cannot say which office a
  stored address was given to.
- **Keep consent on the profile and record office slugs beside it.** A list on a
  1:1 row cannot carry a per-office agreement timestamp, and adds a second place
  for the two to disagree.
- **A separate consent table.** `OrganizationMembership` already exists for
  exactly this pair and already carries the resident role; a new table would
  duplicate its key for no gain.

## Revisit if

A resident needs to consent at an address that differs per office (a work
address for one panel, a home address for another), which the one-address-per-user
model forbids.
