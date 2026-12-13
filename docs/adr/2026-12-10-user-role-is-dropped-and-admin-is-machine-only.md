---
title: The user.roles column is dropped, and admin access is a machine token or nothing
status: active
decided_by: [swain]
date: 2026-12-10
code: ['#TBD']
scope:
  - packages/gp-api/src/authentication/**
  - packages/gp-api/src/admin/**
  - packages/gp-api/prisma/schema/user.prisma
  - packages/contracts/src/users/**
supersedes: []
superseded_by:
---

# The user.roles column is dropped, and admin access is a machine token or nothing

## Decision

Nothing authorizes on `User.roles` any more: `RolesGuard`, `@Roles(...)`,
`AdminOrM2MGuard`, `userHasRole` and `isAdmin` are gone, and every route that
used to authorize a cookie session on `roles.includes('admin')` either moved to
`M2MOnly` or was deleted because nothing called it.

One reader survives, and it is not an authorization check:
`UsersService.assertReusableForMagicLink` still refuses a row with any role, so
the EO magic-link flow cannot mint a sign-in link for a legacy staff account.
That row owns no campaign and may have no Clerk identity, so the campaign and
elected-office checks do not catch it.

**This is the reason the drop is not mechanical.** The check dies with the
column, and nothing else currently marks a legacy staff account, so the
follow-up that drops `roles` has to establish a replacement real-account marker
first. Dropping the column without that reopens the takeover path the magic-link
gate exists to close.

Admin access is a machine token: gp-admin over Vercel OIDC, per
`2026-10-29-gp-admin-is-a-vercel-oidc-machine-caller.md`.

The column and the `UserRole` enum itself are dropped in a follow-up PR, not
this one, for two separate reasons. An old task names every mapped column in its
`user` SELECT and keeps serving through the rollout drain, so a column must
outlive its last reader by one deploy (`packages/gp-api/prisma/AGENTS.md`, and
the #3891/#3893 precedent). And the magic-link gate above still reads it, so
that follow-up carries a replacement marker, not just the migration.

A person's standing inside a campaign or an elected office stays
`OrganizationRole`, which is scoped to one organization and is a separate
concept that never shared this column.

## Context

The roles column was added in December 2024 with the Nest migration and
predates Clerk, gp-admin and M2M entirely. By the time this was written every
human admin action already went through gp-admin as a machine caller.

30 days of prod logs to 2026-11-17 settle it. The `AdminAudit` interceptor records one line
per guarded admin route, and every one of the 4,149 hits in that window was
`authSource: "m2m"`. Zero came from a session. `POST
/authentication/send-set-password-email`, `GET /campaigns/slug/:slug`, `GET
/domains`, all of `/crm/*`, the admin `top-issues` and `positions` mutations,
`PATCH /payments/fix-missing-customer-id` and the admin campaign
update/delete had no hits at all, and no caller in the repo.

The remaining live use was the webapp's "Switch User" button, which is itself
dead: its search endpoint logged zero hits in the same window.

## Alternatives rejected

- **Keep the column and delete only the unread values** (`candidate`,
  `campaignManager`, `demo`). Leaves a two-value enum where one value gates
  routes no session can reach, so the column still reads as a privilege model
  that does not exist.
- **Keep `AdminOrM2MGuard`'s session arm for local debugging.** Anyone could
  then grant themselves prod admin with one SQL `UPDATE`. The guard's own TODO
  (`ENG-6732`) already asked for this removal.
- **Move the session-admin routes to a Clerk permission claim.** Correct in
  principle, but there is no caller to move. Converting routes nothing calls
  would preserve dead surface area to justify a column.

## Revisit if

A second-party UI needs to call gp-api from a browser as staff, without going
through gp-admin's server actions. That is the case where a machine token
stops being enough, and the answer is a Clerk permission claim, never a
per-user column in our own database.
