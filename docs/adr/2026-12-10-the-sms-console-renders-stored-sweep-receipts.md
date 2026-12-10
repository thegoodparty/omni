---
title: The SMS console renders stored sweep receipts, not live vendor reads
status: active
decided_by: [agent]
date: 2026-12-10
code: []
scope:
  - packages/gp-api/src/outreach/**
  - packages/gp-api/prisma/schema/outreachSmsDelivery.prisma
supersedes: []
superseded_by:
---

# The SMS console renders stored sweep receipts, not live vendor reads

## Decision

The gp-admin SMS outreach console reads Peerly through two shapes only: the
specific jobs its open rows point at (the queue's readiness column), and the
`OutreachSmsDelivery` row the inbound sweep already writes (the detail page's
stats). Neither page blocks on a bulk vendor read.

The alternative was to keep optimizing the live calls — a longer cache, a
bigger timebox, a warmer. Those treat the symptom. Both slow paths were
unbounded in what they returned rather than in how they were cached: the queue
read every job the account had ever created (1,477 at 12.3s p90) to populate a
handful of open rows, and the detail page paid a `detailedstats` call (11-18s
p90, up to 18s) inside its own render on every view, when the sweep had already
fetched and stored the same six numbers. Adding a second cache layer would have
left both calls firing on a cold process, which is exactly when staff open the
console during an incident.

The cost is staleness: the detail page's numbers are up to six hours old (the
sweep's interval) instead of live. That is the right trade for delivery
receipts, which move over a send window, not per second — and the review
decisions that need to be current are approval and booking state, which come
from our own row and the job read, both still live.

## Consequences

- `OutreachSmsDelivery` carries `sent_total`, `received_total` and `total_cost`
  in addition to the receipt counters, because it is now the console's data
  source and must hold every number the page renders.
- A completed send with no stored row yet still reads live, bounded to 3s. Any
  other send with no stored row renders no stats instead of asking the vendor
  to confirm a zero.
- The queue's per-job reads are single-flighted and cached per job id, so a
  detail-then-back navigation costs nothing and a mutation invalidates by job.
- `PeerlyP2pJobService.listAccountJobs` and its error message are deleted: the
  account-wide read has no caller, and keeping it invites the regression.
