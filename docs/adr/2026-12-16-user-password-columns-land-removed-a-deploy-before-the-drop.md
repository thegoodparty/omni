---
title: User password columns lose their last reader a deploy before the drop
status: active
decided_by: [swain]
date: 2026-12-16
code: ['#4604']
scope:
  - packages/gp-api/prisma/schema/user.prisma
  - packages/gp-api/src/users/**
  - packages/gp-api/src/authentication/**
supersedes: []
superseded_by:
---

# User password columns lose their last reader a deploy before the drop

## Decision

`User.password`, `User.passwordResetToken` and `User.hasPassword` are legacy
pre-Clerk credential storage. Their readers and writers are removed in this PR;
the columns and the Databricks grant they force are dropped in a follow-up PR
once this release is live in prod.

Password reset, set and change all go through Clerk. Nothing in the product
verifies a local password any more: the only comparison left was in
`PUT /v1/users/:id/password`, which no client called.

## Context

Three commits emptied these columns from the product. `POST
/authentication/send-set-password-email` (the only writer of the reset token)
was deleted in `c0b82e03e5`, and the last writer of `password` and `hasPassword`,
`UsersService.createUser`, in `df820b28eb`. What remained was
`PUT /users/:id/password` and its bcrypt compare, reachable with no caller in
any app.

The columns cannot be dropped in the same release for the reason
`packages/gp-api/prisma/AGENTS.md` records: an old task keeps serving traffic
through the rollout drain and Prisma names every mapped column in its `user`
SELECT and in a `create`/`update`'s RETURNING, so a dropped column fails every
`user` read for the length of the deploy. The same ordering is what #3891/#3893
and #4463/#4492 followed.

`user` is also one of two tables the `databricks_federation` role reads through
a column-level grant rather than a table-level one, because
`user.password` and `user.password_reset_token` are secret columns
(`20261026120000_add_databricks_federation_role`). Once the columns are gone
`user` goes back to `GRANT SELECT ON TABLE public.user`, like every other table,
and both columns come out of the secret-column lists in `scripts/check-databricks-lakeflow.sql`.

## Alternatives rejected

- **Drop the columns with the readers in one PR.** Fails `user` reads for the
  rollout drain.
- **Leave `PUT /users/:id/password` and the columns in place.** Keeps a
  credential store nobody verifies, and keeps a route whose only possible
  effect is writing a hash nothing reads.
- **Keep the table on column-level grants with an empty exclusion list.** A
  grant of every column today is a grant of nothing new tomorrow: a column added
  later would stay unreadable until a migration remembered to grant it, which is
  the opposite of the table-level default every other table gets.

## Revisit if

Someone wants local password storage again. That would be a sign-in change
away from Clerk, not a column re-added under it.
