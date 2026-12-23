---
title: gp-api drops the Contentful integration and the content table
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

# gp-api drops the Contentful integration and the content table

## Decision

The Contentful vendor module, the `content` table and its routes, the
preview-only sync and the `CONTENTFUL_ACCESS_TOKEN` credential are deleted. The
table and the `ContentType` enum are dropped in a migration in the same change.

## Context

The only production reader of the table was `GET /v1/content/type/:type`, and
nothing in omni called it. The sync ran only on previews
(`IS_PREVIEW` in `docker-entrypoint.sh`), so prod rows were frozen at whatever
the seed last wrote. Two November 2026 changes removed the last prod consumers.
What remained was a module-level `requireEnv('CONTENTFUL_ACCESS_TOKEN')` in a
module imported by `AppModule`, making a dead integration a hard boot dependency
and keeping a credential in GP_API_DEV / GP_API_PROD.

Dropping the table here rather than a deploy later is safe because the model is
removed from the schema in this same change: no task, old or new, reads the
table once this is deployed.

## Alternatives rejected

- **Rotate the token and keep the integration.** Nothing in prod reads the
  table, so rotation would pay the cost and leave the boot dependency.
- **Keep the table and only delete the code.** A table nothing reads is a place
  for future code to find stale data; the seed was the only writer left.

## Revisit if

Something needs CMS-managed content again. It would come back with a real
consumer and a store the product can hold to, not a preview-only sync.
