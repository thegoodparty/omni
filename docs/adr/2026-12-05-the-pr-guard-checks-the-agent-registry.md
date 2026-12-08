---
title: The PR guard checks the agent registry, not an engine list
status: superseded
decided_by: [agent]
date: 2026-12-05
code: ['#4267']
scope:
  - packages/judge/src/guard/**
  - packages/gp-api/src/agents/agents.registry.ts
supersedes:
  - 2026-11-30-the-pr-guard-picks-inside-a-code-bound-and-skips-what-it-cannot-compare.md
superseded_by: 2026-12-07-a-required-guard-blocks-only-on-worse.md
---

# The PR guard checks the agent registry, not an engine list

## Decision

The guard still skips a suite a preview cannot run, and it still fails closed
when it cannot read the list of runnable agents. What changed is the list: a
preview runs every agent registered in `packages/gp-api/src/agents/agents.registry.ts`,
so `parseRegistryAgents` reads that registry's keys instead of
`PREVIEW_AGENTS_ON_GP_API` from the deleted `deploy/agentsOnGpApi.ts`. A
missing or unreadable registry is an error, not a reason to run every suite.

## Context

The old check existed because a preview could run only the agents named in the
engine list. With the PMF Engine retired there is no engine list: registration
is the whole set of agents a preview can start. Keeping a second list would
only let the two drift, and silently treating a missing list as "run
everything" would spend paid runs on suites that cannot pass.

## Alternatives rejected

- **Keep a generated list file.** A second source of truth for the same names,
  which is exactly what the engine list became.
- **Fail open when the registry cannot be read.** The old behavior for a
  missing engine list; it hides a broken guard behind paid, failing runs.
- **Hardcode agent names in the judge.** Drift between the guard and the
  registry, with no compile-time link.

## Revisit if

A preview stops running every registered agent, or the registry moves out of
`agents.registry.ts`.
