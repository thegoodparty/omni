---
title: The resident thank-you email is a pg-boss job, sent once per panel seat
status: active
decided_by: [agent]
date: 2026-12-25
code: ['#4748']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/prisma/schema/civicPanelMembership.prisma
supersedes: []
superseded_by:
---

# The resident thank-you email is a pg-boss job, sent once per panel seat

## Decision

When a resident saves their address on a seat that has consent, and they
have a verified phone, `PUT /v1/resident-join/profile` queues
`residentWelcomeEmail` keyed by the seat. The worker sends the email in the
official's name, then stamps `CivicPanelMembership.welcomeEmailSentAt`. A
stamped seat sends nothing. The email is per seat, because it comes from one
office.

## Context

The address is the last step a resident must answer (the match can be
skipped), so it is the one server-side moment that means "setup is done".
A send must never fail the save, and a failure must still reach an alert.

## Alternatives rejected

- Send inline on the request: a Mailgun outage would fail the address save,
  or be swallowed with nobody told.
- Send on the join: the resident has not verified a phone yet, and the email
  names the number they will be texted at.
- Stamp before sending: a crash between the two would mean the resident never
  hears from us. Stamping after can send one extra copy, which is the lesser
  harm.
