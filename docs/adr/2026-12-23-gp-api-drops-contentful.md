---
title: gp-api's content table loses its last reader a deploy before the drop
status: active
decided_by: [swain]
date: 2026-12-23
code: ['#4731']
scope:
  - packages/gp-api/src/content/**
  - packages/gp-api/src/vendors/contentful/**
  - packages/gp-api/prisma/schema/content.prisma
supersedes: []
superseded_by:
---

# gp-api's content table loses its last reader a deploy before the drop

## Decision

The Contentful vendor module, the content module and its routes, the
preview-only sync and the `CONTENTFUL_ACCESS_TOKEN` credential are deleted in
this PR. The `Content` model, the `ContentType` enum and the `content` table
stay for one more release: the model and the table are dropped in the
follow-up PR (#4734) once this release is live in prod.

## Context

The only production reader of the table was `GET /v1/content/type/:type`, and
nothing in omni called it. The sync ran only on previews
(`IS_PREVIEW` in `docker-entrypoint.sh`), so prod rows were frozen at whatever
the seed last wrote. Two November 2026 changes removed the last prod consumers.
What remained was a module-level `requireEnv('CONTENTFUL_ACCESS_TOKEN')` in a
module imported by `AppModule`, making a dead integration a hard boot dependency
and keeping a credential in GP_API_DEV / GP_API_PROD.

The table cannot go in the same release for the reason
`packages/gp-api/prisma/AGENTS.md` records: `prisma migrate deploy` runs when
each new task boots, and ECS keeps the previous release's tasks serving until
the new ones are healthy and drained. Those old tasks still serve
`GET /v1/content/type/:type` (a `findMany` on `content`) and the M2M
`GET /v1/content/sync`, so a dropped table answers them with P2021 for the
length of the rollout. The same ordering is what #3891/#3893 and #4463/#4492
followed, and #4604/#4611 for the user password columns.

## Alternatives rejected

- **Drop the table with the code in one PR.** Fails the two `/v1/content`
  routes on the old tasks for the rollout drain.
- **Rotate the token and keep the integration.** Nothing in prod reads the
  table, so rotation would pay the cost and leave the boot dependency.
- **Keep the table forever and only delete the code.** A table nothing reads is
  a place for future code to find stale data; the seed was the only writer left.

## Revisit if

Something needs CMS-managed content again. It would come back with a real
consumer and a store the product can hold to, not a preview-only sync.
