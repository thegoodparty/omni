---
title: Campaign generation evidence lives on product rows
status: active
decided_by: [agent]
date: 2026-12-05
code: []
scope:
  - packages/gp-api/src/campaignStrategy/**
  - packages/gp-api/src/campaigns/campaignTracker/**
  - packages/gp-api/prisma/schema/campaignStrategy*.prisma
  - packages/gp-api/prisma/schema/campaign.prisma
---

# Campaign generation evidence lives on product rows

## Decision

Stamp the roster size used for opposition research and distinguish generated
opponents from candidate additions on the plan's product rows. The deploy
backfill recovers those facts from the linked run and artifact. The plan poll
can repair a newer write from either engine before a story or roster reset.
If a row cannot be attributed unambiguously, keep it. Both dispatch paths use
the same opposition lease; only its owner may bind a run. The native queue and
link commit together, while the PMF link checks ownership after the SQS send.

Bootstrap and weekly tracker dispatch share a six-day coverage check. A
historical completed PMF generation contributes its start time from the
campaign row. While PMF dispatch is supported, lookup of those runs also covers
queued or in-flight generations and late results from older workers.

## Context

Run inputs and S3 artifacts used to be the only evidence of the roster a plan
saw and which rows the model wrote. Tracker dispatch also depended on the PMF
run table to avoid paying for a second run. The compatibility release lets all
workers write and read the product evidence before the PMF runtime is removed.

## Alternatives rejected

- Use the roster reset itself as a claim. A poll arriving after the reset
  cannot see that the winning poll is about to queue work.
- Infer provenance from row age or name alone, or coverage from the latest
  task date. Neither proves that an agent generated the row, and an empty
  tracker artifact can still represent a successful generation.
