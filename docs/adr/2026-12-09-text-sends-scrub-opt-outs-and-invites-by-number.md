---
title: Text sends scrub opt-outs and civic panel invites by phone number
status: active
decided_by: [bryclevgp]
date: 2026-12-09
code: ['#4399']
scope:
  - packages/gp-api/src/outreach/services/outreachTextDelivery.service.ts
  - packages/gp-api/src/contactInteraction/services/contactInteractionText.service.ts
supersedes: []
superseded_by:
---

# Text sends scrub opt-outs and civic panel invites by phone number

## Decision

The text delivery layer drops a recipient whose cell is a number that opted
out to the org, and, on a send that asks to join the civic panel, a number an
earlier invite already texted. Both are checked at send time in the delivery
layer, from `outreach_text_recipient`, beside the existing per-person scrub.

## Context

Opt-outs and the managed panel's "never invited" criterion were both keyed on
the voter record. The voter file can put more than one record on one number,
so another record on a number that sent STOP could still be texted, and a
household number could get the invite once per record, in different waves.
A STOP legally applies to the number, not the record.

The delivery layer is the one place that sees each recipient's number and
already writes the number every send texted, so it can do both checks
without new storage.

## Alternatives rejected

- Exclude by number in the wave draw. people-api filters by person id only,
  so this needs a phone filter in the Databricks SQL, and it would cover only
  managed waves, not every send.
- Store opt-outs per number in a new table. `outreach_text_recipient` joined
  to the opted-out interaction row already gives the number, with nothing to
  backfill or keep in sync.

## Revisit if

people-api gains a phone filter, which would let the sample branch narrow its
pool upstream and stop coming back short by the scrubbed numbers.
