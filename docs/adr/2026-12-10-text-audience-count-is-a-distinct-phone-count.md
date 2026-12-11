---
title: A text's audience count is a warehouse distinct-phone count
status: active
decided_by: [agent]
date: 2026-12-10
code: ['#4454']
scope:
  - packages/gp-api/src/vendors/peerly/services/p2pPhoneListUpload.service.ts
  - packages/gp-api/src/peopleDb/databricks/databricksVoterSql.util.ts
supersedes: []
superseded_by:
---

# A text's audience count is a warehouse distinct-phone count

## Decision

The Win text flow's audience step and review show the count from
`POST /v1/p2p/phone-list/count`: one Databricks count over the saved list
(or the whole district, with no list named),
cell phone forced, opted-out people and opted-out numbers excluded, counting
distinct cell numbers of people with a state, city and zip. It mirrors what
`buildPhoneList` loads (the cell filter, `resolveOptOutScrub`, the
opted-out phone set from `findOptedOutPhones`, `hasGeoTargetableAddress`,
the duplicate-phone dedupe) without resolving the list. If the count
request fails, the step says so and offers a retry; it never falls back to
the per-person reach.

## Context

The flow used the list detail's `reachability.sms`, a count of people with a
cell. It counted opted-out people and every person on a shared number, so
the audience step promised more texts than the phone list loaded. The count
has to be right before Continue, which is when the phone list is built.

## Alternatives rejected

- Resolve the whole list at the audience step. That is the phone-list build
  itself, paged at about 2s a page, too slow to show on a list pick.
- Subtract the opt-out count from `reachability.sms` in the browser. Still
  wrong for shared numbers and missing addresses.

## Revisit if

`buildPhoneList` changes who it keeps (a new eligibility check, a
different phone normalization, another opt-out source): change the count
with it. Or the opted-out phone set grows large enough that inlining it in
the count SQL is a problem: pass it some other way.
