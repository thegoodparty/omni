---
title: Background agents return to one queue after the PMF cutover
status: superseded
decided_by: [swain]
date: 2026-12-08
code: ['#3835', '#4303', '#4300', '#4349']
scope:
  - packages/gp-api/src/agents/agentRunQueue.ts
  - packages/gp-api/src/jobs/jobs.registry.ts
  - packages/gp-api/src/jobs/jobs.service.ts
supersedes:
  - 2026-12-06-pmf-runtime-removal-needs-a-compatibility-release.md
superseded_by: 2026-12-08-retire-job-queues-after-registry-removal.md
---

# Background agents return to one queue after the PMF cutover

## Decision

New native runs go to `agentRun`, with the same 50-run capacity they had on
`agentRunCompat`. Keep both workers until every serving task routes new work
to `agentRun`, and the temporary queue has drained. Only a subsequent deploy
may delete `agentRunCompat` and its dead-letter queue. That deploy refuses to
start with outstanding jobs or any dead letters in those queues. Record the
fully serving dev and prod revisions and the drain results in the removal
PR before merging; a merged routing PR does not prove that it deployed.

## Context

The first PMF compatibility release kept new native jobs away from workers
that did not know the new product-side provenance and leases. Both live
workers now run the same native agent handler with the same payload. Dropping
the temporary queue in the routing deploy would race old producers and could
discard delayed work or dead letters. Neither deploy changes the product-side
provenance or the native runtime's backfill requirements.

## Alternatives rejected

- Revert the compatibility change: it also protects product writes and is
  not just a queue change.
- Delete or move live jobs during the routing deploy: keeping the old worker
  running preserves their retries, delay, and dead-letter provenance.
