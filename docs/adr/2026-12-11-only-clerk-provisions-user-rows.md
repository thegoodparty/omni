---
title: Only Clerk provisions user rows; the admin create-user route is gone
status: active
decided_by: [swain]
date: 2026-12-11
code: ['#TBD']
scope:
  - packages/gp-api/src/admin/users/**
  - packages/gp-api/src/users/services/users.service.ts
  - packages/gp-api/src/users/schemas/**
supersedes: []
superseded_by:
---

# Only Clerk provisions user rows; the admin create-user route is gone

## Decision

`POST /admin/users` and `UsersService.createUser` are removed. The only way a
`user` row comes into existence is `findOrProvisionByClerk`, which always sets
`clerkId` from a Clerk identity it just resolved or created. An admin who needs
to onboard someone sends them the ordinary sign-up; the product already
provisions the row on their first authenticated request.

## Context

`createUser` was the last reachable code path that could insert a `user` row with
`clerkId` NULL. It was written for the pre-Clerk register flow, which was deleted
when Clerk landed, and it survived with no callers: gp-admin's `AdminResource`
exposes only `impersonateUser` and `createSignInLink`, and prod shows two rows
ever created through it, both internal test accounts.

It also owned every write of the legacy `password` and `hasPassword` columns, so
it was the only remaining producer of credential-shaped data that nothing
verifies. `User.clerkId` cannot become NOT NULL while a reachable writer can
leave it NULL.

## Alternatives rejected

- **Mint a Clerk identity in the route.** Preserves a capability with no
  consumer. An admin-created row also cannot set a password (the schema is
  `.strict()` over four fields), so the person still has to sign up through Clerk
  to get in; the route only front-runs the row.
- **Leave the route and gate `clerkId` in code.** Every reader already handles
  NULL, but the column would keep meaning nothing and the writer would keep
  producing NULLs, which is the thing this change exists to stop.

## Revisit if

Admins need to pre-create accounts for people before they sign up. The right
shape then is an invitation through Clerk, not a local row with no identity.
