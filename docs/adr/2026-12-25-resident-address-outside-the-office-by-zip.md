---
title: The resident address step also refuses a ZIP nobody in the district lives in
status: active
decided_by: [vickiechiang]
date: 2026-12-25
code: ['#4749']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/src/peopleDb/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: [2026-12-25-resident-address-outside-the-office]
superseded_by:
---

# The resident address step also refuses a ZIP nobody in the district lives in

## Decision

`PUT /v1/resident-join/profile` keeps the state check and adds one more: it
asks the warehouse whether anyone in the office's district (its L2 people)
has the address's 5-digit ZIP (`VoterQueryService.hasZipInDistrict`, one
`SELECT 1 ... LIMIT 1` over the district-scoped people table). No one there
answers 400 with the same `RESIDENT_ADDRESS_OUTSIDE_AREA` code, and nothing
is saved. The page shows the error under the ZIP field.

The read has a 10s budget. A district that cannot be resolved, a read that
fails, or one that runs out of time is "cannot tell", and the address saves.

## Context

The state check alone let through a Maplewood official's resident who lives
three towns over. The product call was to block on the ZIP (vickiechiang, in
the session that built this): an address whose ZIP no one in the district
lives in is outside it.

ZIP is the finest boundary the typed address and the district's people agree
on without a geocode. A ZIP that straddles the district line still passes,
which is the safe direction: a real resident is never blocked.

## Alternatives rejected

- Geocoding the address against the district's shape: still no shape source
  in gp-api.
- A cached ZIP list per district: one more thing to keep fresh, for a read
  that already answers in well under a second on a warm warehouse.

## Revisit if

District shapes become readable from gp-api, or the warehouse read starts
holding residents on the address step.
