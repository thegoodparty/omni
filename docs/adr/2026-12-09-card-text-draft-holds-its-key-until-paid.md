---
title: A chat card's text draft holds the card's key until the send built from it is paid
status: active
decided_by: [bryclevgp]
date: 2026-12-09
code: ['#4409']
scope:
  - packages/gp-api/src/outreach/services/outreachDraft.service.ts
  - packages/gp-api/src/outreach/services/outreachServeSmsPurchase.service.ts
  - packages/gp-api/src/outreach/services/outreach.service.ts
  - packages/gp-api/src/outreachProposal/outreachProposal.controller.ts
  - packages/contracts/src/outreach/OutreachDraft.schema.ts
  - packages/gp-webapp/app/dashboard/shared/agent-chat/cards/proposalFlows.tsx
  - packages/gp-webapp/app/dashboard/outreach/v2/sms/SmsFlow.tsx
supersedes: []
superseded_by:
---

# A chat card's text draft holds the card's key until the send built from it is paid

## Decision

A text opened from a chat card autosaves a `draft` row under the card's
`proposalKey`, on Win and Serve. The card finds its draft by that key
(`GET /outreach/by-proposal-key/:proposalKey/draft`) and the assistants read
it the same way. The send built from the draft names it
(`sourceDraftOutreachId`) and carries no key. At payment, one transaction
nulls the draft's key and sets it on the paid row, then the draft is deleted.
Every send of a card also records the card in a non-unique `cardProposalKey`,
so two tabs can each build one; the purchase claims a card's sends under a
lock on that key, refuses the one paid second, and moves `proposalKey` from
whichever unpaid row holds it to the one paid.
On Serve the card's priority link lives in the draft's `draftState`
(`channel: 'text'`), and the send's create copies it from there.

## Context

Card texts were excluded from autosave, so an elected official who wrote a
card's text, added an image and picked a date lost all of it on close.
`proposalKey` is unique on `Outreach`, and `findByProposalKey` treats a row
under it as the card's send, so the key can sit on only one row and only a
paid one may read as sent.

## Alternatives rejected

- **Track a card's sends through the draft chain alone.** Once the key moved
  more than once (a keyed send replacing the draft, a stale tab, a reopen),
  the guards keyed on `sourceDraftOutreachId` missed a duplicate in each new
  arrangement; the card itself is the stable thing to key on.
- **Key on both the draft and the send.** The column is unique.
- **Key on the send from checkout on, as before.** The card would lose its
  draft the moment checkout starts, and an abandoned checkout would leave
  the draft keyless in the hub's single-draft slot.
- **Store the draft id on the card.** Cards are persisted tool calls the
  server never rewrites, and the assistants would need the conversation to
  find the draft.
- **Columns for the priority link on the draft.** A draft is not linked to
  a priority until it is paid, and `recordOutreachSent` reads those columns
  with the key; a draft carrying them would read as a sent check.
