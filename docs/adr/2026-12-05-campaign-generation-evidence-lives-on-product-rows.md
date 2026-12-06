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
supersedes: []
superseded_by:
---

# Campaign generation evidence lives on product rows

## Decision

Stamp the roster size used for opposition research and distinguish generated
opponents from candidate additions on the plan's product rows. The deploy
backfill uses the plan's linked run and artifact to recover those facts once;
when an old native writer persists during deploy drain, the next plan poll
repairs the newer result from its linked `AgentRun`. When provenance cannot
be recovered, retain the existing rows rather than risk deleting a candidate's
addition. A timestamp on the plan leases a roster reset to one dispatcher,
which queues and binds its run in one transaction. Tracker bootstrap and weekly
dispatch both read the last completed legacy generation's start from a backfilled
campaign timestamp and honor the same six-day native run coverage check.

## Context

Retiring the PMF Engine also removed the historical run reads used to refresh
opposition research and to avoid a second paid tracker generation in a covered
week. The stored product data did not have those facts.

## Alternatives rejected

- Reintroduce a runtime read of the retired run table or its S3 artifacts. The
  product would depend on data slated for removal.
- Use the roster reset alone as the dispatch claim. A poll that first reads the
  plan after the reset cannot tell that the winning poll is about to queue work.
- Infer opponent provenance from row age or names alone, or tracker coverage
  from the last task's date. Manual rows and scheduled dates do not prove that
  an agent generated anything, and a completed tracker result can be empty.
