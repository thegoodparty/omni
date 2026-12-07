---
title: Product briefings read the Postgres artifact
status: active
decided_by: [swain]
date: 2026-12-07
code: ['#4323']
scope:
  - packages/gp-api/src/meetings/controllers/meetingsBriefings.controller.ts
  - packages/gp-api/src/meetings/services/briefingPdf.service.ts
  - packages/gp-api/src/chats/briefing-chats/services/briefingContext.service.ts
supersedes: []
superseded_by:
---

# Product briefings read the Postgres artifact

## Decision

The authenticated briefing JSON route, public share PDF, and annotation chat
use `MeetingBriefing.artifact` as the sole source of briefing content. An S3
pointer on the row records provenance; it is not an alternate product store.
The public PDF still validates the fields it renders, and the share and chat
access rules are unchanged.

## Context

Native runs already publish briefing JSON to the product row. Before cutover,
all 930 production briefing rows with legacy S3 pointers were verified to
have equivalent full JSON in Postgres that passed the UI and PDF checks.
Removing the read fallback therefore does not require a data or schema change.
Staff artifact and transcript reads, existing bucket retention, agenda uploads,
and non-production fixture writes are separate and unchanged.

## Alternatives rejected

- **Keep the read fallback.** It makes legacy object availability part of a
  product read even though the product row already holds the full content.
- **Remove pointers or retire buckets in this change.** Neither is needed to
  switch the product readers, and staff history retains its existing S3 reads.
