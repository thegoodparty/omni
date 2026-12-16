---
title: Bubbles are tenth-mile cells, one person allowed, clustered in the browser
status: active
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4560']
scope:
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/contracts/src/people/CivicPanelSummary.schema.ts
  - packages/gp-api/src/peopleDb/databricks/districtCensusSql.util.ts
  - packages/gp-api/src/priorities/services/censusComposition.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/contacts/services/civicPanelSummary.service.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/BubbleShareMap.tsx
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/results/**
supersedes: [2026-12-15-places-show-as-a-bubble-map.md]
superseded_by:
---

# Bubbles are tenth-mile cells, one person allowed, clustered in the browser

## Decision

Both bubble maps (where a priority's answers came from, and where the civic
panel's members live) count people in the warehouse on cells of
`PLACE_BUBBLE_CELL_DEGREES` (0.0015°) and send only cells: center, people,
and the cell's share of the people and of the district's residents. A cell
of one person is sent. A person's id or exact point never leaves the
warehouse: the statement returns cell indexes and counts, and the mapper
keeps only whole indexes.

0.0015° is about 167 m north to south and 120 to 140 m east to west at US
latitudes, close to a tenth of a mile. That spans a block or so of homes,
so a one-person bubble says the block, never the house.

The browser clusters the cells with maplibre's GeoJSON source (`cluster:
true`, `clusterProperties` summing people and both shares). Close bubbles
fold into one with a count and split as the map zooms in; a click zooms to
where a cluster splits. A cluster is sized by its people and colored by the
existing over / under / about-even rule on its summed shares, which equals
summed people against summed residents since every share divides by the
same totals. The map stops at zoom 15 (`BUBBLE_MAX_ZOOM`), where a cell is
still about 35 px wide, wider than the smallest bubble. Clusters end at 14.

Counts stay background-job results (`priorityResultsCensusRefresh`,
`civicPanelBubblesRefresh`). `BUBBLES_VERSION` moved to 2 in both, so stored
half-mile squares recount, and a view serves the last stored while the
recount is queued.

## Context

Bryan wanted single bubbles that cluster where dense and unfold on zoom,
like Zillow, and was fine with a bubble standing for one person as long as
it never shows an address. Half-mile squares with a three-person floor hid
small panels and early answers entirely.

## Alternatives rejected

- **Send each person's point and cluster that.** It is an address.
- **Keep half-mile squares and cluster them.** Too coarse to unfold into
  anything; most districts are a few dozen squares.
- **`@googlemaps/markerclusterer` or a new `supercluster` dependency.** The
  first is for Google Maps; maplibre already ships supercluster in its
  GeoJSON source, so nothing new is needed.
- **Cluster on the server per zoom level.** Every zoom would need a request
  or a stored pyramid; the cells are small enough to send once.

## Revisit if

A district is dense enough that a tenth-mile cell holds one home, or the
cell count makes the payload slow on a phone.
