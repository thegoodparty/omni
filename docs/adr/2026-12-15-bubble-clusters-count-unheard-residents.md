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

Besides the cells holding people, the bubbles payload now carries the
residents of every other cell as `people: 0` rows, summed per half-mile
square (`PLACE_AREA_CELLS`, 5 tenth-mile cells a side). When a district has
more than `MAX_UNHEARD_AREAS` (1000) such squares, the warehouse widens them
2, 4, ... 64 times, the first that fits, so a statewide district stays a few
dozen kilobytes. The rows go into the same clustered GeoJSON source, so a
cluster's summed `districtShare` covers everyone who lives where it sits;
the circle layer filters `people > 0`, so they are never drawn and a
cluster of only them never shows. Each cell with people also carries its
half-mile square's shares (`areaShare`, `areaDistrictShare`), and a bubble
standing alone is colored by those, not by its own tenth-mile cell.

These rows hold resident counts only, never a respondent or a point:
square indexes and counts, checked by `mapPlaceBubbles`, which also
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
- **Fold unheard residents into the nearest cell with people on the
  server.** Changes what a cell's `districtShare` means and depends on how
  the browser clusters, which the server does not know.
- **Color by a new "not enough to say" state for lone cells.** A new legend
  entry and color; the half-mile square answers the question with the
  existing three.

## Revisit if

Clusters at the widest zoom need finer resident sums than half a mile, or a
district needs squares wider than 32 miles.
