---
title: Test mode's made-up people are spread across the district's real census shares
status: active
decided_by: [bryclevgp]
date: 2026-11-30
code: ['#PENDING']
scope:
  - packages/gp-api/src/testMode/**
  - packages/gp-api/src/managedPanelWaves/**
  - packages/gp-api/src/priorities/services/priorityRead.service.ts
  - packages/gp-api/src/priorities/services/priorityResults.service.ts
  - packages/gp-api/src/priorities/services/priorityAnswerCoding.service.ts
  - packages/gp-api/src/contacts/services/civicPanelSummary.service.ts
  - packages/gp-api/src/outreach/services/managedPanelFundingReconcile.service.ts
supersedes: [2026-11-26-test-mode-civic-panel-writes-made-up-rows.md]
---

# Test mode's made-up people are spread across the district's real census shares

## Decision

The Test mode `civicPanel` family still writes ordinary rows on the test org
for made-up people (uuid v5 of the org slug and an index, never a voter file
id) from one shared fixture, and the wave fan-out, the answer coding sweep
and the funding reconcile's unpaid-send check still skip test orgs. What
changes is every read that looks people up in the warehouse. For a test org
it reads the district's real census and frame with no people
(`personIds: []`, `answers: []`), then spreads the made-up members,
respondents and theme people across the real shares
(`src/testMode/util/fixtureCensus.util.ts`): each dimension holds its share
exactly, by largest remainder. The panel's seats and group bars, the
priority read (so "Who you're hearing from" and the group seats), each
theme's signal, and the results map all fill in. Map points come from the
district's precomputed density centroids in election-db, never an address.

## Context

The first version stored a test org's priority read as no read and left
every person-keyed warehouse read to come back empty, so staff saw empty
seats, "Census figures are not available" and an empty map, which is not
what an official sees. No made-up id may reach the warehouse, and no real
person's record or address may stand in for a made-up one.

## Alternatives rejected

- **Sample real voters from the district and show their points and cells.**
  Fills the views, but puts real people's records behind made-up answers.
- **Store a canned read and canned seats per test org.** Shows numbers that
  do not match the district the test office is on.
