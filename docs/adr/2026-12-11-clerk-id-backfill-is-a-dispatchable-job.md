---
title: A user without a Clerk identity gets one from a dispatchable backfill, locked when its domain cannot receive mail
status: active
decided_by: [swain]
date: 2026-12-11
code: ['#TBD']
scope:
  - packages/gp-api/src/users/services/userClerkIdBackfill.service.ts
  - packages/gp-api/src/jobs/jobs.registry.ts
supersedes: []
superseded_by:
---

# A user without a Clerk identity gets one from a dispatchable backfill, locked when its domain cannot receive mail

## Decision

`userClerkIdBackfill` is a dispatchable job in `JOBS` that gives every user
with a null `clerkId` a Clerk identity, so `User.clerkId` can become NOT NULL.
It takes `{ mode, cohort, limit, lock }`, binds an existing identity when Clerk
already has one for the address, and mints a passwordless identity only when it
does not.

A minted identity on a domain that cannot receive mail is created `locked`. The
refusal is checked **per candidate**, not against the payload's `cohort`:
`cohort: 'all'` sweeps the mistyped-domain rows up with everything else, so a
guard keyed on the cohort would let the unsafe combination through by asking for
more rather than less. Lock runs before the bind for the same reason — a bound
row leaves the job's scope for good, so a lock that failed once could never be
retried.

## Context

Two populations have no identity. Production holds rows created before the
Clerk migration, 157 of them, all campaign owners; dev held 8,250, deleted
rather than minted. The second is drift: gp-api has no Clerk webhook receiver,
so a Clerk user deleted out of band leaves a `clerkId` on a row, or a row with
no identity at all, and nothing detects it.

Most of production's cohort mistyped its email at signup (`gmail.con`,
`gmail.coml`, `icloud.con`). Those domains do not resolve, so an identity
minted there can never be signed into by its owner — and because Clerk creates
email addresses verified, an unlocked one would be redeemable by whoever
registers the domain next. That is the whole reason `lock` is not left to the
operator.

## Alternatives rejected

- **A script under `scripts/` reading the prod Clerk secret.** Rejected by
  the dispatchable-job record this one extends: a staff-run backfill is a
  registry entry, and the script shape is what secretless secret management
  removes.
- **Classifying the cohort with a live DNS lookup.** The same dispatch would
  mint on one day what it skipped on another, and the result would depend on
  whoever answers for the domain that week. A fixed list of mistyped-provider
  shapes is reproducible and reviewable.
- **Making `clerkId` NOT NULL first and backfilling after.** The constraint
  cannot be added while a row would violate it, and every create path already
  sets it, so the column waits on the data rather than the reverse.

## Revisit if

A Clerk webhook receiver lands. That makes the drift half of this job
unnecessary, and only the historical backfill remains, which runs once.
