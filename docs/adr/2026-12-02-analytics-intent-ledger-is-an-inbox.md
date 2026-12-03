---
title: The analytics intent ledger is an inbox synced to Govern
status: active
decided_by: [datawithtristan]
date: 2026-12-02
code: ['#4227']
scope:
  - packages/runbooks/scripts/python/intent_ledger.py
  - packages/runbooks/scripts/python/analytics_event_health.py
  - packages/runbooks/scripts/python/monitored_events.yaml
  - .claude/skills/triage-instrumentation-gaps/queue-f-intents.md
supersedes: []
superseded_by:
---

# The analytics intent ledger is an inbox synced to Govern

## Decision

Rows in `intents:` in `monitored_events.yaml` are temporary. Weekly triage writes each
row's meaning into Amplitude Govern through `event-metadata` (status, supersession,
`fires_on`), then deletes the row. Govern stays the system of record for an event's
status. Until a row is synced the health monitor reads it directly, and after the sync it
reads the same fact from Govern's `not in use` status, so a quiet event retired on purpose
is unflagged either way. Rows older than 30 days are listed in the digest as not synced.

## Context

Since #4215 every PR that changes an analytics event adds a row, so the ledger grows with
every event PR. Govern already carries each event's status and lineage, and the explorer,
the console and the warehouse read it there. Two stores of the same fact would drift.

## Alternatives rejected

- Keep every row forever: the file grows without bound, and the monitor would have two
  places to check for the same answer, which can disagree.
- Make the ledger the system of record instead of Govern: everything downstream already
  reads Govern, and it would all have to move.

## Revisit if

Rows move to one file per PR (the guard's open question): pruning becomes deleting the
file, but the decision stands.
