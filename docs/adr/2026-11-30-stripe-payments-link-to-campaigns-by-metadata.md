---
title: Stripe payments link to campaigns by PaymentIntent metadata, read back with Stripe search
status: active
decided_by: [agent]
date: 2026-11-30
code: [] # add the PR number when it opens
scope:
  - packages/gp-api/src/vendors/stripe/**
  - packages/gp-api/src/payments/**
  - packages/gp-api/src/paymentHolds/**
  - packages/gp-api/src/admin/campaigns/**
supersedes: []
superseded_by:
---

# Stripe payments link to campaigns by PaymentIntent metadata, read back with Stripe search

## Decision

Every Stripe customer belongs to the payer (`user.metaData.customerId`, made
by `StripeService.ensureCustomer`), so a campaign manager paying for a
candidate's campaign pays as themselves (a product call; the metadata link
and the search read-back are the agent's). A payment reaches its campaign
through `campaignId` (and `organizationSlug`, `userId`, `purchaseType` where
known) stamped on the PaymentIntent itself: checkout sessions through
`payment_intent_data.metadata`, outreach holds and robocall charges in their
create calls. The admin campaign view reads them back with Stripe's
PaymentIntent search on `metadata['campaignId']`, capped at three pages of 100.

## Context

One-time checkouts were email-only, so each completed session minted a new
Stripe customer and the GP ids sat only on the session, which refunds,
disputes and Stripe's own payment list never show. Staff had no way to see a
campaign's payments.

## Alternatives rejected

- A customer per campaign: a manager's card and receipts would sit under the
  candidate's customer, and one payer would be split across campaigns.
- A local payments table written from webhooks: a second ledger to keep in
  step with Stripe for a read-only staff view, with a backfill for every
  path that charges.

## Revisit if

Staff need payments from before this change, Pro subscription invoices, or
more than 300 a campaign, or Stripe search's eventual consistency (about a
minute) starts to matter for the view.
