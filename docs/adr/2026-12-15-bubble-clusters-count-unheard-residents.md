---
title: Bubble clusters count the residents nobody answered from, on half-mile squares
status: active
decided_by: [agent]
date: 2026-12-15
code: ['#4573']
scope:
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/gp-api/src/peopleDb/databricks/districtCensusSql.util.ts
  - packages/gp-api/src/priorities/services/censusComposition.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/BubbleShareMap.tsx
supersedes: []
superseded_by:
---

# Bubble clusters count the residents nobody answered from, on half-mile squares

## Decision

This extends `2026-12-15-bubbles-cluster-on-tenth-mile-cells.md` and keeps
every decision in it: tenth-mile cells, a bubble of one person, clustering
in the browser on zoom, and the over / under / about-even colors.

Every cell with people now stands for the residents of its half-mile
square (`PLACE_AREA_CELLS`, 5 tenth-mile cells a side) that nobody was heard
from too: the warehouse splits a square's unheard residents across its cells
with people, by their residents, into their `districtShare`. A square with
no one heard comes as a `people: 0` row of its residents alone. When a
district has more than `MAX_UNHEARD_AREAS` (1000) such squares, the
warehouse widens them 2, 4, ... 64 times, the first that fits, so a
statewide district stays a few dozen kilobytes. The rows go into the same
clustered GeoJSON source; the circle layer filters `people > 0`, so they
are never drawn and a cluster of only them never shows. Each cell with
people also carries its half-mile square's shares (`areaShare`,
`areaDistrictShare`), and a bubble standing alone is colored by those, not
by its own tenth-mile cell.

Folding into the cells keeps a cluster's sums right however maplibre
groups the points: at close zoom a cluster is narrower than a half-mile
square, and a separate residents-only point there could fall outside the
cluster it belongs to.

Unheard residents travel as resident counts only, never a respondent or a
point: square indexes and counts, checked by `mapPlaceBubbles`, which also
refuses a `people: 0` row narrower than a half-mile square.

## Context

With only the cells holding people sent, a cluster's resident sum left out
the cells around it nobody answered from, so its ratio always ran well over
one and every bubble read blue, while the list under the map named areas at
0% of their share. A tenth-mile cell alone expects a fraction of a person,
so any one answer there read as over.

## Alternatives rejected

- **Send every residents-only tenth-mile cell.** Exact sums, but tens of
  thousands of rows for a large district, on every view.
- **Send every half-mile square's unheard residents as its own point.**
  Right at the default zoom, but a cluster narrower than the square misses
  it and reads as over again.
- **Color by a new "not enough to say" state for lone cells.** A new legend
  entry and color; the half-mile square answers the question with the
  existing three.

## Revisit if

Clusters at the widest zoom need finer resident sums than half a mile, or a
district needs squares wider than 32 miles.
