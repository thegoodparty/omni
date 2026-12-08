---
title: A dead-letter redrive reopens only agent runs that can safely resume
status: active
decided_by: [swain]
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

Every background agent must declare `allowDeadLetterRedrive: true` or `false`.
There is no default. Admin redrive reopens a failed run only if its agent
allows it, resetting the run and moving the job to its recorded source queue
in the same database transaction. Preserve the checkpoint and artifact and
apply the normal run validation and schema compatibility rules. The setting
does not change automatic retries or redrive that does not reopen a failed
run. Agent jobs use the admin redrive path, not the CLI.

Redrive does not undo the previous failure handler. If the same run exhausts
its attempts again, `onFailure` runs again with the same run ID. Allow
reopening only when the failure hook and write paths are safe to repeat,
including after newer work has started. The
[agent guide](../../packages/gp-api/src/agents/AGENTS.md#dead-letter-redrive-policy-by-agent)
records each agent’s choice.

## Context

The worker marks the run failed when its last attempt throws. Moving only
the job leaves that run terminal: the worker skips it even though pg-boss
records a successful replay. Meeting briefings recheck ownership and cannot
replace a newer briefing. Other agents can settle product state or advance
an external process in their failure hook. Reopening one without its own
safety decision can duplicate that work or confuse its ownership.

## Alternatives rejected

- Reopen every failed run: not every agent can safely resume after its
  failure hook has run or newer work has started.
- Default every agent to either value: silence would hide a product decision
  the author must make.
- Create a fresh run on every redrive: a generic queue operation cannot
  safely rebind product records, and would discard a usable checkpoint.
