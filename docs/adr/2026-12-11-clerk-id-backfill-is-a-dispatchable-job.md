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

An identity on a domain that cannot receive mail is created `locked`; one on a
deliverable domain is never locked, because that would take away an account its
owner can actually reach. Both follow from the address, not from the payload:
`cohort: 'all'` sweeps up both kinds, so a payload-wide answer is wrong for one
half whichever way it goes, and the refusal for an unlocked mint over an
unreachable address is therefore checked per candidate.

Lock runs before the bind, because a bound row leaves the job's scope for good
and a lock that failed once would never be retried. A mint also reuses an
identity an earlier attempt created rather than failing on the duplicate, so a
retry cannot mint a second credential for one person.

`mint` requires `maxUserId`, the window `count` reported. `limit` alone does not
bound a retry: the rows attempt one bound drop out of `clerk_id IS NULL`, so the
next attempt starts further down the table and a batch of 10 can process 19.
A `count` with no `maxUserId` takes the first `limit` rows and reports the last
id, so it can describe a batch smaller than the cohort; a dispatch that carries
a `maxUserId` reads that window whole and refuses if it is over `limit`
rather than truncating it silently.

`mint` also requires `allowUnlockedUserIds`: the ids the classifier could not
clear, which `count` lists as `wouldStayUnlocked` paired with their emails, so
the preview can be pasted straight into the mint payload. Printing one without
the other made the staged flow impossible to finish from the count output. No fixed list can name a
custom domain, and minting one verified and unlocked is unrecoverable once
bound, so the operator has to look at those rows and accept them explicitly.
Locking alone does not cover this — it only ever applies to rows the classifier
named.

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
- **Classifying the cohort with a live DNS lookup in the job.** The same
  dispatch would mint on one day what it skipped on another, and the result
  would depend on whoever answers for the domain that week. The job uses a
  fixed list, and `mode: count` is where a human checks it against reality.
- **Treating `.co` and `.cm` as typos.** Both are real TLDs and Google owns
  `gmail.co` and `gmail.cm`, where mail delivers. Classifying them as
  unreachable would lock a person out of an account they can reach — the exact
  failure this record is written to prevent.
- **A static list that claims completeness.** Measured against production's
  157, the classifier names 108 of the 144 unreachable addresses and no
  reachable one. The remaining 48 are custom domains and run-on typos that no
  fixed list can see. It is a conservative subset by construction, so the
  `count` output is compared to the expected cohort before the first mint.
- **Making `clerkId` NOT NULL first and backfilling after.** The constraint
  cannot be added while a row would violate it, and every create path already
  sets it, so the column waits on the data rather than the reverse.

## Binding an existing identity

An existing Clerk identity is bound only when it holds the address **verified**.
Any Clerk user can add an address to their own account without proving they
control it, so binding whichever identity merely mentions it would hand the
campaign account to whoever did that. `syncEmailFromClerk` refuses an unverified
address for the same reason. When several identities hold one address, the
verified one wins and an unverified-only match is skipped for a person to look
at, never bound.

## Revisit if

A Clerk webhook receiver lands. That makes the drift half of this job
unnecessary, and only the historical backfill remains, which runs once.
