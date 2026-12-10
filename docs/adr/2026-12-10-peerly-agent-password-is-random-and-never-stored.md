---
title: A candidate's Peerly agent password is random and never stored
status: active
decided_by: [bryclevgp]
date: 2026-12-10
code: ['#4427']
scope:
  - packages/gp-api/src/vendors/peerly/services/peerlyAgent.service.ts
  - packages/gp-api/src/outreach/services/outreachPeerlyAgent.service.ts
supersedes: []
superseded_by:
---

# A candidate's Peerly agent password is random and never stored

## Decision

When gp-api creates a candidate's Peerly agent login, it sends a random
32-byte password once and keeps it nowhere: not in the database, logs,
errors, Slack or Segment. Nobody ever knows it. The candidate sets their own
through Peerly's password reset, prompted by HubSpot emails that the
`Voter Outreach - Peerly Agent Created` event drives.

## Context

Peerly's create-agent API requires a password. Candidate Success made agents
by hand, then through Zapier, with one shared default password and an email
telling the candidate to reset it. Anyone who knew the default could log in as
any candidate who had not reset yet. Peerly's request logging and axios error
formatting both include the request body, so the password is redacted from
the debug log and stripped from errors before they are formatted.

## Alternatives rejected

- A shared default password: anyone who knows it can answer as the candidate.
- Generating a password and emailing it: it would sit in an inbox and in our
  email provider, and we would have to hold it to send it.

## Revisit if

Peerly adds invitations or SSO, so no password has to be set for the
candidate at all.
