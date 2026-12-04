---
title: Rebind opponent research in the transaction that replaces its run
status: active
decided_by: [agent]
date: 2026-12-04
code: ['#4267']
scope:
  - packages/gp-api/src/agents/agents.service.ts
  - packages/gp-api/src/agents/defineAgent.ts
  - packages/gp-api/src/raceOpponent/opponentResearchAgent/opponentResearch.agent.ts
---

# Rebind opponent research in the transaction that replaces its run

## Decision

The native engine gives an agent's optional `onSuperseded` hook the old run ID,
the exact replacement ID, and the transaction that queues the replacement.
`opponent_research` moves only the active product row bound to the old ID. A
judge run has no bound row, so neither it nor its replacement claims one.

## Context

When a run's manifest changes, the native engine queues a replacement under a
new ID with the same input. A campaign can have several opponent-research runs,
and judge runs can have identical input. The product has to recognize the
replacement before it starts, or its publish hook may drop the findings or
write them to the wrong row.

## Alternatives rejected

- **Adopt the latest run on read or at publication.** Organization, agent name,
  and even identical input don't distinguish the replacement from a judge run.
- **Store a successor pointer on every run.** Exact IDs are already available in
  the queue transaction; opponent research only needs to update its binding.
