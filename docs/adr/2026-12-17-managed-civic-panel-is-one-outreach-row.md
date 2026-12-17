---
title: A managed civic panel is one outreach row, edited in place until the day before its first wave
status: active
decided_by: [agent]
date: 2026-12-17
code: ['claude/focused-wright-6ertj2']
scope:
  - packages/gp-api/src/outreach/services/outreachManagedPanelRow.service.ts
  - packages/gp-api/src/outreach/util/managedPanelCampaignRow.util.ts
  - packages/gp-api/src/contacts/services/managedCivicPanel.service.ts
  - packages/gp-api/prisma/schema/outreach.prisma
supersedes: []
superseded_by:
---

# A managed civic panel is one outreach row, edited in place until the day before its first wave

## Decision

Approving a managed civic panel writes one `Outreach` row tied to it
(`managedCivicPanelId`, unique). That row stands for every wave: the
history hides each wave's send and the confirmation text, and derives the
row's status, day, text count and results from the panel and its waves at
read time. The row is stored `pending` with no date, list or count, so no
send, completion or results sweep ever acts on it.

The official can change the invite on that row until the day before the
first wave (`managedPanelInviteEditable`). An edit is recorded
(`editedAt`, `editedById`), not a new approval, and it takes the wave
draw's advisory lock so it cannot cross a draw.

## Context

The warm welcome approves the panel on "Set it up", so no draft row is
left in the history, and the waves only show up one by one once they send.
Officials could not see or change what was about to go out in their name.
One row for the whole campaign and the edit window were the product call;
how to store and serve it was the agent's.

## Alternatives rejected

- One history row per wave: the official sees one campaign, and a per-wave
  row says nothing before the first wave is drawn.
- Keeping the invite draft alive after approval: the draft is a different
  object (no funding, no waves) and would have to be reconciled with the
  panel.
- Storing the display status on the row: the wave job would have to keep a
  second copy in step with the panel.

## Revisit if

Officials need to change the invite after waves start, which would need
per-wave copies of the invite.
