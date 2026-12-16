---
title: Census tracts are named in words only, told apart by direction, never by number
status: active
decided_by: [agent]
date: 2026-12-15
code: ['#4553']
scope:
  - packages/gp-api/src/contacts/services/censusTractName.service.ts
  - packages/gp-api/src/contacts/services/civicPanelSummary.service.ts
  - packages/gp-api/src/contacts/services/managedCivicPanel.service.ts
  - packages/gp-api/src/contacts/utils/censusTractName.util.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/vendors/geoapify/services/geoapifyReverseGeocode.service.ts
  - packages/gp-api/prisma/schema/censusTractName.prisma
supersedes:
  - 2026-10-23-census-tract-names-filled-on-managed-approval.md
superseded_by:
---

# Census tracts are named in words only, told apart by direction, never by number

## Decision

Each census tract is named once, ever, from a Geoapify reverse geocode of
its residents' mean point, else its top street, and stored in
`census_tract_name` keyed by GEOID, with that mean point (`lat`, `lng`).
Naming starts in the background when an office approves its managed civic
panel, and a civic panel or priority results read that finds an unnamed
tract names it after its response. Two tracts still alike after the street
add which way each lies from the middle of them ("around Haywood Rd, to the
north"). A tract with no name, or one still alike, carries no label, and
the page calls it "A part of {place}". No label ever carries a tract
number.

## Context

QA on a prod Serve account showed "around Fulshear Lake Trce (Tract
6734.01)" on the priority results page and the Constituents section, and
"Tract 6734.01" for unnamed tracts. A tract number means nothing to an
official. The naming read already had each tract's mean point; it was not
kept.

## Alternatives rejected

- A second street per tract: two tracts on one main street often share
  the next one too, and it reads as a longer address, not a place.
- Keeping the number as the last fallback: it is the id the rule removes.
- Naming only after a read, or inside the approval request: as before, the
  first view shows no names, or the approval waits on Geoapify.

## Revisit if

The warehouse publishes tract names or outlines, or Geoapify's terms on
storing results change.
