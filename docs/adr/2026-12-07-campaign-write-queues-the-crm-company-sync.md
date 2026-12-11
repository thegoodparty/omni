---
title: A campaign write queues the HubSpot company sync instead of awaiting it
status: active
decided_by: [agent]
date: 2026-12-07
code: ['#4317']
scope:
  - packages/gp-api/src/campaigns/services/campaigns.service.ts
  - packages/gp-api/src/campaigns/services/crmCampaigns.service.ts
  - packages/gp-api/src/crm/hubspot.service.ts
  - packages/gp-api/src/jobs/jobs.registry.ts
supersedes: []
superseded_by:
---

# A campaign write queues the HubSpot company sync instead of awaiting it

## Decision

A campaign write queues the `crmCampaignSync` job and answers once its row is
committed; it does not await the HubSpot company write. Sends carry a
per-campaign group (`crm-campaign:<id>`), so one campaign's syncs run one at a
time in order and a company create cannot race the save that follows it. A
HubSpot call carries a deadline as well: the client's agent destroys a socket
that is idle for 15s, so a stall rejects instead of hanging. A failed company
update rethrows, so the job spends one of its three attempts and dead-letters;
a failed create still swallows, because a lost response may already have made
the company and a retry would make a second one.

## Context

On 2026-12-07 a prod `PUT /v1/campaigns/mine` (campaign 334277) went silent for
119.6s, and the gateway closed it at its ~120s idle timeout with no status
(ENG-11842). The request was parked on one HubSpot company PATCH that ran 305s
and ended as a Cloudflare 524, after the campaign row had already committed
about a second in. Every other PUT of that route answered in 41-863ms.

Two facts made that possible. The save awaited a third-party write it did not
depend on, and the HubSpot client had no deadline: `@hubspot/api-client` takes
no fetch-level timeout, its bundled node-fetch 2.7 takes no abort signal, and an
agent `timeout` only marks the socket idle, which node-fetch never listens for.

## Alternatives rejected

- **Keep the inline await and only add the deadline.** A third-party call stays
  in the response path, so a save can still pay 15s, and nothing bounds how
  often.
- **Fire and forget (`void trackCampaign`).** No retry, no dead letter and no
  visibility into a write that never landed; a task stopping mid-write loses it.
- **An outbox table written in the save's transaction.** Stronger delivery, but
  it duplicates the queue every other background write in this repo already
  goes through.
- **Queue the sync without a group.** Two syncs both read an empty `hubspotId`
  and both create a company for the same campaign.

## Revisit if

Something reads the HubSpot company right after a save and needs it there, or
the lag between a save and the company write shows up as a problem. The two
TCR-compliance call sites that still await the sync inline are the remaining
ones to move.
