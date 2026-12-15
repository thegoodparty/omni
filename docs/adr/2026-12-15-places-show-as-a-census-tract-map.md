---
title: Places show as a census tract map, from stored Census Bureau outlines
status: superseded
decided_by: [bryclevgp]
date: 2026-12-15
code: ['#4550']
scope:
  - packages/contracts/src/people/CensusTractShapes.schema.ts
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/gp-api/src/contacts/services/censusTractShape.service.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-webapp/app/dashboard/contacts/citizens-panel/components/TractShareMap.tsx
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/results/**
supersedes: [2026-12-14-priority-results-show-places-by-census-tract.md]
superseded_by: 2026-12-15-places-show-as-a-bubble-map.md
---

# Places show as a census tract map, from stored Census Bureau outlines

## Decision

Where a priority's answers came from, and where the civic panel's members
are on the Constituents page, are one map: each major census tract's
outline shaded by its share of the answers (or members) against its share
of the district. Blue is more than its share, orange fewer, gray about
even. Nothing on it is a home or a point. Age, gender and race stay petals.

`GET /v1/priorities/:id/results` adds `tracts` to each place. Outlines come
from `GET /v1/contacts/civic-panel/tract-shapes`, which reads them from
`census_tract_shape` and fetches a missing tract once, ever, from the
Census Bureau's TIGERweb service, simplified to about 20 m. No request
touches the warehouse for a shape.

A precinct has no outline, so a district with no tract data gets the list
alone. The map's list names every place, so it reads without WebGL.

## Context

The petals of places (2026-12-14) made where answers came from abstract.
Bryan asked for a tract map lit by where people answered, on the results
page and the Constituents page, with the petals kept for age, gender and
race (Dec 15). The bloom's center also read "at their share" while
counting places over their share, which now reads "at least their share".

## Alternatives rejected

- **Grid squares from where residents live** (`areaOfTracts`). Squares
  are not tracts, and they come from a per-request warehouse read.
- **Fetching TIGERweb from the browser.** It ties page loads to a
  government service and its uptime. Stored once, a page reads Postgres.

## Revisit if

The warehouse publishes tract outlines: read them from there instead of
TIGERweb, and drop the table.
