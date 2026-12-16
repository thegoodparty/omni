---
title: Places show as a bubble map of half-mile squares, never under three people
status: superseded
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4552']
scope:
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/contracts/src/people/CivicPanelSummary.schema.ts
  - packages/gp-api/src/peopleDb/databricks/districtCensusSql.util.ts
  - packages/gp-api/src/priorities/services/censusComposition.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/contacts/services/civicPanelSummary.service.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/BubbleShareMap.tsx
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/results/**
supersedes: [2026-12-15-places-show-as-a-census-tract-map.md]
superseded_by: 2026-12-15-bubbles-cluster-on-tenth-mile-cells.md
---

# Places show as a bubble map of half-mile squares, never under three people

## Decision

Where a priority's answers came from, and where the civic panel's members
live on the Constituents page, are one bubble map. People are snapped to
squares of `PLACE_BUBBLE_CELL_DEGREES` (0.008°, about half a mile) and
drawn as one bubble per square, at the square's center. A bubble is never
at a person's point. Its size is how many of them live there; its color
is their share against the square's share of residents: blue over, orange
under, gray about even. Age, gender and race stay petals. The list under
the map still names the major tracts.

A square with fewer than `PLACE_BUBBLE_MIN_PEOPLE` (3) people is never
drawn and never leaves the server: the warehouse statement drops it, the
mapper drops it again, and the contract refuses one. The shares still
divide by everyone, so a dropped square is not hidden by inflating the
rest.

The squares are counted by background jobs (`priorityResultsCensusRefresh`,
`civicPanelBubblesRefresh`) and stored in Postgres. A page serves what is
stored and queues a refresh when it is stale; it never reads the
warehouse. Missing counts mean no map for now, never a slow page.

## Context

The tract map (#4550) needed tract outlines, which the warehouse does not
have (DATA-2663), so it fetched them from the Census Bureau's TIGERweb and
cached them. Bryan chose bubbles on Dec 15 to drop that outside
dependency: "We can do bubbles and make them not super precise." A half
mile is coarse enough that a bubble stands for a neighborhood, and three
people is the floor below which a bubble could point at a household.

## Alternatives rejected

- **Keep the tract map on TIGERweb.** It ties the map to a government
  service, and its outlines had to be stored by us.
- **Fuzz each person's point.** A jittered point is still one person, and
  enough of them average back to the home.
- **The 400 m results grid (`DISTRICT_GRID_CELL_DEGREES`).** A few blocks
  is too fine to stand for a neighborhood once drawn as a bubble.

## Revisit if

The warehouse publishes tract outlines and Bryan wants tracts back on the
map, or a district is small enough that half-mile squares leave most
people in squares under three.
