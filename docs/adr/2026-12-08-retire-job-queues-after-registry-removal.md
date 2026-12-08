---
title: Removing a queue from the registry retires it after rollout
status: active
decided_by: [swain]
date: 2026-12-08
code: ['#4349', '#4356']
scope:
  - packages/gp-api/src/jobs/**
  - packages/gp-api/deploy/scripts/retire-job-queues.sh
  - .github/workflows/release.yml
supersedes:
  - 2026-12-08-background-agents-return-to-one-queue.md
---

# Removing a queue from the registry retires it after rollout

## Decision

The registry is the only list of gp-api queues to maintain. A removal PR
requires evidence that all publishers are gone in production and that the
queue and its dead letters have drained. Review enforces that prerequisite;
the release does not check occupancy before deleting queues.

gp-api owns the application queues in its database's `pgboss` schema. After
a full rollout triggered by a push to `main`, the release train compares the
live queue names with the serving registry and deletes undeclared queues,
excluding pg-boss's internal `__pgboss__` queues. Dev and prod reconcile their
own databases. Manual releases can target an earlier revision and never
delete queues. Boot does not delete queues, and there is no registration table.
A retirement error does not block promotion; the next automatic release
checks the live queues again.

## Context

The PMF cutover temporarily split native work across two queues. [#4347](https://github.com/thegoodparty/omni/pull/4347)
routes new work back to `agentRun` before [#4349](https://github.com/thegoodparty/omni/pull/4349)
removes the drained queue. `agentRun` remains the single background agent
queue. This replaces the separate retirement list and boot check for future
queue removals, not the requirement to retire publishers first.

## Alternatives rejected

- Delete unknown queues at app startup: an old task can delete a queue it
  never knew about during a rolling deploy.
- Keep a retirement list or a registration table: the registry and live
  pg-boss queue names already provide both inputs.
