---
title: A resident's sign-up from a shared link is recorded on their panel seat
status: active
decided_by: [agent]
date: 2026-12-25
code: ['#4747']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/prisma/schema/civicPanelMembership.prisma
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/join/**
supersedes: []
superseded_by:
---

# A resident's sign-up from a shared link is recorded on their panel seat

## Decision

The thank-you screen's "Share with neighbors" shares `/join/<slug>?src=share`.
The join page passes `source: 'share'` to `POST /v1/resident-join`, which
writes it to `CivicPanelMembership.joinSource` (a nullable `CivicPanelJoinSource`
enum) on a new seat only. Null is the official's own link and every seat
written before the column. The source survives the Google round trip in the
same `sessionStorage` marker that resumes the join.

The value is set once and never updated: a resident who opens a shared link
after joining keeps the source they joined with. `?src=share` is not evidence of
anything and grants nothing; it only labels a join the resident started
themselves.

## Context

The official wants to know how many residents came from neighbors. That is a
fact about one membership, so it sits on the seat, where a panel read can count
it, rather than only in analytics, which the official never sees.

## Alternatives rejected

- Analytics only: the official never sees Amplitude.
- A free-text column: the values stop being known.
- A `ContactStatusSource` value: that table is keyed by person id, which does
  not exist until the match.

## Revisit if

A second source appears (a QR code, a mailer). Add an enum value.
