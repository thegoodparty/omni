---
title: Publish gp-api event-loop advisories from trusted main
status: active
decided_by: [nikao]
date: 2026-12-21
code: ['#4695']
scope:
  - .github/workflows/gp-api-advisory.yml
  - scripts/pr-gp-api-advisory.py
  - scripts/pr-ready-wait.sh
supersedes: []
superseded_by:
---

# Publish gp-api event-loop advisories from trusted main

## Decision

Keep measurements in the existing gp-api CI workflow. After that workflow
completes, a separate workflow from `main` treats its artifacts as data and
updates one advisory comment. Only its publish job has PR write permission.
It checks the current PR head, run, and attempt before writing. The readiness
watcher uses the same reader against Actions artifacts instead of depending
on the comment. Retain first-attempt flags across reruns of the same run.

## Context

The 250 ms raw heartbeat catches stalls across routes and jobs. CI runner
contention can also delay it. Flags, missing evidence, and investigations are
informational and do not affect `Validate (gp-api)` or merge readiness. PR
tests can change files and artifact contents, so their data cannot be trusted
as executable code by a job with PR write permission.

## Alternatives rejected

- Comment from a test shard: gives PR revision code a write credential and
  makes shards race to publish a partial result.
- Use the PR comment as the agent's data source: introduces a dependency on
  comment ordering and availability after the actual test results exist.
