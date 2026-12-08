---
title: Legacy run provenance does not depend on the historical run table
status: active
decided_by: [agent]
date: 2026-12-07
code: ['#4334']
scope:
  - packages/gp-api/prisma/schema/migrations/20261207235000_detach_legacy_run_guards/**
  - packages/gp-api/prisma/schema/meetingBriefing.prisma
  - packages/gp-api/prisma/schema/meetingResourceLocation.prisma
  - packages/gp-api/prisma/schema/userAgendaUpload.prisma
  - packages/gp-api/prisma/schema/ordinanceCodeRecord.prisma
supersedes: []
---

# Legacy run provenance does not depend on the historical run table

## Decision

Keep historical run IDs on product rows as provenance, without foreign keys to
`experiment_run`. Keep all native run foreign keys. Native writes use
`agent_run` and bounded product evidence, never the historical run table or
staff archive. Keep the historical table for existing reporting readers.

The strategy and race-opponent fences still protect product rows already bound
to a PMF compatibility run from unmarked mutations. Copy only those run IDs
and their organization to a private ownership projection. It follows
organization deletion and is not available to Databricks or public CDC. New
writes bind native run IDs; the ownership projection does not accept ongoing
PMF writes or confer execution ownership.

## Context

Removing history readers did not remove the runtime SQL lookups or the four
legacy foreign keys. Some guards can reuse saved timestamps or outcomes, but
those projections do not tell whether a historical owner was a compatibility
run. Existing IDs are also needed for exact artifact-source comparisons.

## Alternatives rejected

- **Query the historical table or the staff archive.** Native writes would
  still depend on history, and the archive is private staff data.
- **Classify all historical IDs as compatibility runs or none of them as
  such.** Either blocks legitimate mutations or weakens the existing fences.
