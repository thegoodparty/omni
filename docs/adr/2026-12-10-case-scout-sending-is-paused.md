---
title: The case scout holds each night's handoff in the bucket and sends nothing to Delegate while pairwise suites are skipped
status: superseded
decided_by: [dealvz]
date: 2026-12-10
code: ['#4447']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/deploy/index.ts
supersedes: []
superseded_by: 2026-12-13-case-scout-sends-to-delegate-in-dev.md
---

# The case scout holds each night's handoff in the bucket and sends nothing to Delegate while pairwise suites are skipped

## Decision

`CASE_SCOUT_SEND_TO_DELEGATE` is off in dev and prod, as it already was on
previews. The scout still runs every night (`CASE_SCOUT_ENABLED` stays on):
it drafts, gates, writes `runs/<runId>/handoff.json`, posts the Slack note
and moves the marker. Because the marker moves, a held night is never sent
later; a person reads it in the bucket. Dev and prod keep the webhook keys,
so turning sending back on is a one-line change.

## Context

Sending turned on in
`2026-11-25-case-scout-sends-to-delegate-in-prod.md`, and Delegate appends
each batch to the pairwise chat suites (`campaign_assistant.eval.ts`,
`chief_of_staff.eval.ts`). Since
`2026-12-09-the-pr-guard-runs-preview-backed-assertions.md`, those suites
register as skipped and the case stability gate that let a case PR merge is
off. Each night Delegate still opened a PR adding cases to suites that no
longer run, and nothing merged them. The scout will be pointed at assertion
suites in a later change. This record changes only that record's line that
the scout still hands off cases; its guard decision stands.

## Alternatives rejected

- **Turn the scout off.** Each night's handoff and Slack note are still
  worth a person's read while the target suites change.
- **Keep sending.** Each night adds an open PR no one merges, against suites
  that do not run.

## Revisit if

The scout writes to assertion suites, or pairwise suites run again.
