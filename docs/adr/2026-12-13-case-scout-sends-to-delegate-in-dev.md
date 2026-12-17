---
title: The case scout sends its nightly batch to Delegate in dev, and prod waits for a checked dev PR
status: superseded
decided_by: [dealvz]
date: 2026-12-13
code: ['#4515']
scope:
  - packages/gp-api/src/caseScout/**
  - packages/gp-api/deploy/index.ts
supersedes: [2026-12-10-case-scout-sending-is-paused.md]
superseded_by: 2026-12-17-case-scout-sends-to-delegate-in-prod-only.md
---

# The case scout sends its nightly batch to Delegate in dev, and prod waits for a checked dev PR

## Decision

`CASE_SCOUT_SEND_TO_DELEGATE` is `true` in dev and stays `false` in prod and
previews. Each dev night now posts its version 2 batch to Delegate, which
opens one draft PR adding the cases to `knownFailing`, with no fix attempts,
and never marks it ready. Prod turns on in a later one-line change, after a
person has checked a real dev PR from the new workflow.

## Context

Sending was paused on 2026-12-10 because the cases went into pairwise suites
that no longer run. Since then the scout drafts assertion cases into the
Chief of Staff and Campaign Manager case lists (contract version 2), both
suites are on main and pass in the PR guard, and Delegate's
`case-scout-handoff` workflow takes version 2
(`2026-12-11-delegate-adds-each-scout-case-and-tries-to-fix-it.md`). A dev
batch's PR is a draft that never merges and touches only a case list, so it
runs no paid check and changes nothing users see.

## Alternatives rejected

- Turn on dev and prod together: the first prod night would be the first run
  of Delegate's new workflow, with fix PRs on real code and paid checks.
- Keep sending paused: nothing would test the new handoff end to end.

## Revisit if

The dev PR is wrong, or Delegate refuses the batch.
