---
title: An office's text draft keeps the send's own columns and an image the API uploads
status: active
decided_by: [agent]
date: 2026-12-02
code: ['#4211']
scope:
  - packages/gp-api/src/outreach/outreachServeDraft.controller.ts
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/gp-api/src/outreach/services/outreachServeSmsPurchase.service.ts
  - packages/contracts/src/outreach/OutreachDraft.schema.ts
supersedes: []
superseded_by:
---

# An office's text draft keeps the send's own columns and an image the API uploads

## Decision

A Serve text draft is an `Outreach` row of type `text`, status `draft`, org
scoped with `campaignId` null, holding the send's own fields: `message`,
`imageUrl`, `voterFileFilterId`, `plannedSendAt`, `plannedRecipientCount`. It
never writes `textCount` or `scheduledLocalDate`, which the purchase prices
from and the send reads. It is saved multipart on `/outreach/serve/drafts`,
and the API uploads the image under `serve-text/<org>/draft/`. The text
create names the draft as `sourceDraftOutreachId`, and the purchase deletes
it once the send is paid and enqueued, so a checkout left unpaid keeps it.

## Context

The finished Serve text is the same row shape, so its columns hold
everything a reopen needs, the way Win's p2p draft does
(`2026-12-01-draft-state-is-a-json-snapshot.md` keeps JSON for flows whose
finished rows do not exist yet). The Serve send uploads its image through
the polls presign and posts the URL. A draft's delete removes its image.

## Alternatives rejected

- **A `draftState` channel for Serve text.** A second copy of fields the row
  already has, and the history and drawer read the columns.
- **Taking a client image URL, as the send does.** A draft delete would then
  remove whatever object the client named.
- **Deleting the draft at create.** Leaving checkout would lose the draft,
  the case paid Win texts already avoid
  (`2026-12-01-paid-text-deletes-its-source-draft-on-the-server.md`).
