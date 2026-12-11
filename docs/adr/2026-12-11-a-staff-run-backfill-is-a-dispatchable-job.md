---
title: A staff-run backfill is a dispatchable job in the registry, not a script
status: active
decided_by: [swain]
date: 2026-12-11
code: []
scope:
  - packages/gp-api/src/jobs/**
  - packages/gp-api/src/admin/jobDispatch/**
  - packages/gp-admin/src/app/dashboard/jobs/**
  - packages/contracts/src/jobs/**
---

# A staff-run backfill is a dispatchable job in the registry, not a script

## Decision

A backfill or replay staff run by hand is an entry in `JOBS` with
`dispatchable: true`. gp-admin's Jobs page lists every such entry and renders
its payload form from the `schema` the entry already declares, via
`z.toJSONSchema`. Dispatching calls the same `JobsService.send()` every code
path calls, so the payload is validated against the same schema and the job
gets the same retries, dead-letter queue, alerts and `maxConcurrent` as any
other.

There is no separate backfill registry, no label or description field, and no
per-backfill console page or admin controller.

## Context

Backfills had no single shape. Some were `scripts/backfill-*.ts` that boot a
Nest context against a prod database and need prod secrets to run; some were
bespoke admin endpoints dispatching a job (`winOfficeResearchBackfill`,
`winReplyBackfill`), each with its own controller, its own console entry and
its own copy of the payload shape in gp-admin. Two questions had no answer in
the codebase: how do I mount a backfill, and how do I run it.

The registry already holds everything a dispatch surface needs. Each entry has
a zod schema, so the form is derived rather than written twice, and `send()`
already validates against it.

The scripts are also the part secretless secret management removes: the
alternative to a console dispatch is not "an engineer runs the script", it is
"nobody can".

## Alternatives rejected

- **A second registry of backfills that mints queues.** Queue settings would
  live in two places and drift. Backfill is a flag on a job, not a second
  concept.
- **A descriptor with a label, description and preview function.** The label
  is a second name for a queue name the operator can read, and a preview is
  per-backfill code the flag cannot express — a `dryRun` in the payload does
  the same job and is already the convention both backfills that exist
  follow.
- **Keeping scripts and adding a console.** Two ways to run one backfill, and
  only one of them is visible.

The two routes that dispatched a backfill before this record still exist and
are documented as exceptions in `packages/gp-api/src/jobs/AGENTS.md`
§ Dispatchable jobs: neither adds a third shape, and a new backfill does not
get one.

## Revisit if

The console starts queueing bulk dispatches itself, at which point the "the
operator is the fan-out" caveat stops being true and the payload needs a
selector rather than a record id.
