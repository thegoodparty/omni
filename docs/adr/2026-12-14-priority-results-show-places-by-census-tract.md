---
title: A priority's results show where answers came from by census tract, never by point
status: superseded
decided_by: [bryclevgp]
date: 2026-12-14
code: ['#4535']
scope:
  - packages/contracts/src/priorities/PriorityResults.schema.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-webapp/app/dashboard/priorities/[priorityId]/results/**
supersedes: []
superseded_by: 2026-12-15-places-show-as-a-census-tract-map.md
---

# A priority's results show where answers came from by census tract, never by point

## Decision

`GET /v1/priorities/:id/results` returns `places`: each major tract of the
priority's read (an area, in a district read by areas) with its share of
the district and of the coded answers, and a name for people. It returns no
coordinates. The page draws them as petals, the same chart as who you're
hearing from, so every view of who answered reads one way and none of them
can be traced to a home. This replaces the map points in
`2026-11-30-test-mode-people-spread-across-the-real-census.md`; the rest of
that record stands.

## Context

The results page drew a heat grid from each respondent's rooftop point,
rounded to about 100 m. On a small district a lone square still pointed at
a block, and the page used a third chart shape beside the civic panel's
seats and petals. Bryan asked for one view across all of them, by census
tract, to keep answers anonymous (Dec 14).

## Alternatives rejected

- **Coarser grid squares.** Still a picture of where people live, and
  still a separate chart.
- **Tract outlines on a map.** The warehouse has no tract outlines yet, and
  a map with few answers per tract says less than a share does.

## Revisit if

Tract outlines are published and officials ask to see places on a map;
draw them from `places`, never from points.
