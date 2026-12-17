---
title: The case scout sends its nightly batch to Delegate in prod only
status: active
decided_by: [swain]
date: 2026-12-17
code: ['#4639']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/deploy/index.ts
supersedes: [2026-12-13-case-scout-sends-to-delegate-in-dev.md]
superseded_by:
---

# The case scout sends its nightly batch to Delegate in prod only

## Decision

`CASE_SCOUT_SEND_TO_DELEGATE` is `true` in prod and `false` in dev and
previews. Prod sends each night's version 2 batch to Delegate, which opens one
PR per case adding it to the suite's `active` list and tries to fix the agent
(`2026-12-11-delegate-adds-each-scout-case-and-tries-to-fix-it.md`). Dev and
previews hold each night's handoff at `runs/<runId>/handoff.json` in the
bucket, post the Slack note and move the marker, so a held night is never sent
later. Previews never run the scout, send nothing and keep none of the webhook
keys. `CASE_SCOUT_NIGHTLY_CAP` is `1` in prod so the first nights with sending
on open one case PR at most; it is raised once a person has read the first fix
PRs.

## Context

Dev batches come from staff testing and test accounts, not real candidate
chats, so they should not reach Delegate as case PRs. Prod's chats are the real
ones the scout exists to learn from. A dev PR checked the handoff format and
PR creation only: dev opens one draft PR adding cases to `knownFailing`, with
no fix attempts and no paid check, so the fix path and the "AI Evals" check
run for the first time on prod's first night. That is why the prod nightly cap
starts at 1.

## Alternatives rejected

- Keep sending in dev only: every dev night would open draft case PRs from
  staff testing that no one merges, while real prod cases waited.
- Send in dev and prod: dev's staff and test chats would reach Delegate.

## Revisit if

Dev needs sending back on to test a change to the handoff or Delegate's
workflow, or prod sending needs to pause again.
