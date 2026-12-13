---
title: The civic panel invite's draft is one Serve text Outreach row per office
status: active
decided_by: [agent]
date: 2026-12-11
code: ['#4484']
scope:
  - packages/gp-api/src/outreach/outreachServeDraft.controller.ts
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/gp-api/src/outreach/util/managedInviteDraft.util.ts
  - packages/gp-api/src/contacts/services/managedCivicPanel.service.ts
  - packages/contracts/src/outreach/OutreachDraft.schema.ts
  - packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx
supersedes: []
superseded_by:
---

# The civic panel invite's draft is one Serve text Outreach row per office

## Decision

The managed civic panel invite saves as a `draft` Outreach row of type
`text`, `campaignId: null`, with `draftState.channel: 'managed_invite'` and
no image, list, count or proposal key. There is at most one per office:
the create upserts under `pg_advisory_xact_lock(hashtext('managed_invite:<org>'))`.
It rides the Serve draft routes, gated on `serve-citizen-panels`, and is read
back by `GET /outreach/serve/drafts/managed-invite`. Approving the managed
civic panel deletes it in the approval's transaction.

## Context

An official who closed the invite without setting it up lost their words.
The draft had to reopen from the chat card and show under Your outreach with
the other drafts, which list from `Outreach` rows.

## Alternatives rejected

- **A column on the managed civic panel enrollment.** No enrollment exists
  before approval, and the history would need a second source to list it.
- **A card `proposalKey`.** The card's key is per chat call, so a second
  card would start a second draft for the same invite.
