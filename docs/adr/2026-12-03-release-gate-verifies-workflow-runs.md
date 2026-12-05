---
title: The release gate verifies workflow runs by ID when the index is unreadable
status: active
decided_by: [agent]
date: 2026-12-03
code: ['#4254']
scope:
  - .github/scripts/await-checks.py
  - .github/workflows/release.yml
supersedes: []
superseded_by:
---

# The release gate verifies workflow runs by ID when the index is unreadable

## Decision

Read the per-workflow listing for the target commit first. If the listing is
empty or cannot be read, use the commit's check runs to find Actions run IDs.
Read each linked workflow run by ID. Count it only if its workflow path, event,
branch and SHA match the required `main` push. Use the result of the whole
workflow. If the gate still cannot confirm a result, wait up to the deadline
and fail with the unavailable checks identified.

## Context

On December 2, 2026, four per-workflow queries by `head_sha` returned no runs
for `4261e4bb` during a GitHub Actions outage. All six required workflows had
already passed. The release gate treated empty listings and request failures
as pending work, so it waited an hour and stopped the release (ENG-11831).

## Alternatives rejected

- Poll longer. The index remained incomplete after the gate timed out.
- Use check-job names and results directly. The same job name can appear in
  a PR, a manual run or another workflow. A job can pass even when its
  workflow fails.
- Bypass the gate when GitHub cannot confirm a result. That could deploy a
  commit that never passed its checks.
- Move the workflow checks into the release train. That would eliminate
  the cross-workflow lookup but could serialize builds and tests that now run
  on each push. It is outside this incident fix.
