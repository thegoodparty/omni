---
title: A dead-letter redrive reopens only agent runs that can safely resume
status: active
decided_by: [agent]
date: 2026-12-08
code: ['#3970', '#4348']
scope:
  - packages/gp-api/src/admin/jobDeadLetters/**
  - packages/gp-api/src/agents/defineAgent.ts
  - packages/gp-api/scripts/jobs-dead-letter.ts
supersedes: []
---

# A dead-letter redrive reopens only agent runs that can safely resume

## Decision

The admin redrive reopens a failed run and moves the job back to its recorded
source queue in the same database transaction. Only agents that opt in may
reopen a failed run. Preserve the checkpoint and artifact, and let the
worker revalidate ownership and resume as it does on an automatic retry. The
CLI does not redrive agent jobs because it cannot apply this policy.

## Context

The worker marks the run failed when its last attempt throws. Moving only
the job leaves that run terminal: the worker skips it even though pg-boss
records a successful replay. Meeting briefings recheck ownership and cannot
replace a newer briefing. Other agents can settle product state or advance
an external process in their failure hook. Reopening one without its own
safety decision can duplicate that work or confuse its ownership.

## Alternatives rejected

- Reopen every failed run: not every agent can undo the product effects of
  its failure hook.
- Create a fresh run on every redrive: a generic queue operation cannot
  safely rebind product records, and would discard a usable checkpoint.
