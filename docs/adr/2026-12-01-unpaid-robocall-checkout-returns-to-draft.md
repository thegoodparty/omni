---
title: An unpaid robocall checkout returns to draft before any money moves
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4170']
scope:
  - packages/gp-api/src/outreach/services/outreachRobocallReturnToDraft.service.ts
  - packages/gp-webapp/app/dashboard/outreach/v2/robocall/RobocallFlow.tsx
supersedes: []
superseded_by:
---

# An unpaid robocall checkout returns to draft before any money moves

## Decision

A Pro candidate's robocall that reaches the pay step from a saved draft is
converted to `pending_payment` in place, and goes back to `draft` if it is
left unpaid: when the candidate leaves the pay step
(`POST /v1/outreach/robocall/:outreachId/return-to-draft`) and, for a tab that
closed, from the hourly `robocallAbandonedCheckoutSweep` once it has been idle
for two hours. The revert is a compare-and-swap on the robocall satellite that
matches only a checkout the pay step made from a draft
(`OutreachRobocall.convertedFromDraftAt`, set by the conversion and cleared by
the revert) that no money has touched: settle state `pending_payment` with no
saved card, authorization hold, charge or redeemed promo. `date` moves back to
`plannedSendAt`. Checkouts that never were drafts, including every unpaid
checkout from before this change, are left alone.

## Context

History hides `pending_payment` rows, so a converted draft the candidate walks
away from disappeared. A robocall cannot send as a separate row the way a text
now does, because its recording can belong to one robocall only. Money on a
robocall moves only after the pay step's card is confirmed, so before that the
row can safely become a draft again, and any later authorize call on it is
refused rather than charged.

## Alternatives rejected

- **Show converted checkouts in history as drafts without changing status.**
  Every reader of `pending_payment` (sweeps, free offers, priority flow) would
  have to learn a second meaning of it.
- **The same revert for texts.** A text's Stripe checkout session stays
  payable for 24 hours, so a payment could land on a row that is a draft
  again, paid and never sent. Texts send as their own row instead.
