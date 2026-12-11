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

- `OutreachSmsDelivery` carries `sent_total`, `received_total`, `total_cost`
  and the `project_id` it was read from, because it is now the console's data
  source and must hold every number the page renders. The totals are nullable
  (NULL means unknown, and the page reads live) and carry a DB default so a
  task on the previous release can still insert during a rollout.
- The console serves a stored row only when its `project_id` is the row's live
  job and its totals are known. A replaced job's receipts belong to a job that
  was canceled, and a pre-existing row cannot know replies or cost; serving
  either would report a send's deliveries or a $0.00 as if it were real.
- A completed send with no usable stored row still reads live, bounded to 3s
  for the page, and that answer is persisted. Persisting it is what keeps the
  fallback from being permanent: the sweep covers only 14 days and skips sends
  without a captured phone list, while the Sent tab lists 90, so otherwise
  every open of an older send would race the expensive read again.
- `readDeliveryStats` is shared with the sweep, which takes the console's
  default vendor bound rather than the page's 3s, so a slow read in the sweep
  is stored rather than dropped.
- The queue's per-job reads are single-flighted and cached per job id, so a
  detail-then-back navigation costs nothing and a mutation invalidates by job.
- `PeerlyP2pJobService.listAccountJobs` and its error message are deleted: the
  account-wide read has no caller, and keeping it invites the regression.
