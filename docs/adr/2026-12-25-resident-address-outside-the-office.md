---
title: The resident address step refuses an address in another state, and nothing finer
status: superseded
decided_by: [agent]
date: 2026-12-25
code: ['#4747']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: []
superseded_by: 2026-12-25-resident-address-outside-the-office-by-zip
---

# The resident address step refuses an address in another state, and nothing finer

## Decision

`PUT /v1/resident-join/profile` reads the office's state and answers 400 with
`RESIDENT_ADDRESS_OUTSIDE_AREA` when the resident's address is in a different
one. The state comes from the organization's `overrideDistrictId` district when
set, else its position. Nothing is saved, and the page shows an alert that
keeps the fields so a mistyped address can be fixed.

A state that cannot be read (no position, an election read that fails, a value
that is not a 2-letter code) is "cannot tell", and the address saves. A P.O. box
is refused by the contract on every path.

## Context

The product call was to block an address outside the official's area rather
than let it through (vickiechiang, in the session that built this). The open
question was how to tell.

The state is the one boundary where the typed address and the district agree on
spelling, so a mismatch is certain and a block is never wrong. A city, county or
ward line is not: the district carries an L2 name, not a shape, and comparing a
typed city to it would block real residents whose mailing city differs from
their district's name. Checking that properly needs a geocode and a
point-in-district lookup, which this module does not run.

"Cannot tell" lets the resident through because the module's standing rule is
that a system error never holds a resident on a step.

## Alternatives rejected

- Comparing the typed city to the district's L2 name: blocks real residents
  whose mailing city differs from the district's name.
- Geocoding the address and testing it against the district's shape: right,
  but needs a shape source and a geocode on every save. Out of scope for this
  change.

## Revisit if

District shapes become readable from gp-api. An address in the right state but
outside the district is accepted today, and a geocoded check can replace this
one without changing the error code or the page.
