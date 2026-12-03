---
title: The likely voters meter counts contacts at read time from existing rows
status: active
decided_by: [agent]
date: 2026-12-01
code: ['#4174']
scope:
  - packages/gp-api/src/campaigns/voterContacts/**
  - packages/gp-webapp/app/dashboard/campaign-manager/LikelyVotersMeter.tsx
supersedes: []
superseded_by:
---

# The likely voters meter counts contacts at read time from existing rows

## Decision

`GET /v1/campaigns/mine/voter-contacts` totals a campaign's voter contacts
when it is read: every `contact_interaction_*` row for the organization (the
same rows the CRM's "Contacts made" filter counts), delivered
`OutreachEmailRecipient` rows, and the contacts the candidate recorded by hand
in `campaign.data.reportedVoterGoals`, minus social views, digital ad
impressions and yard signs. Nothing new is stored. The Win Home meter divides
the total by 5 and caps it at the win number.

## Context

Before this, the only contact count was `reportedVoterGoals`, which moves only
when a candidate types a number. Texts, robocalls, emails, door knocks and
calls sent through GoodParty never reached it, so a meter built on it sat
still for the candidates who use the product most. The per-person interaction
rows already exist for every send and log.

## Alternatives rejected

- **Increment `reportedVoterGoals` from each send path.** Five write paths,
  each with its own retry, cancel and refund handling; a cancel would have to
  subtract, and any missed path drifts silently. It would also keep growing a
  JSON blob the campaigns module asks not to grow.
- **A stored counter column.** Same write-path problem, plus a backfill.

## Revisit if

The count gets slow for very large organizations (four indexed counts plus
one join today), or the CRM's definition of a contact changes.
