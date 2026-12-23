---
title: Residents agree to hear from the office on the join form, and never see a password
status: active
decided_by: [agent]
date: 2026-12-23
code: ['#4738']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: []
superseded_by:
---

# Residents agree to hear from the office on the join form, and never see a password

## Decision

The join form asks for first name, last name, email and one consent box. The
consent version travels with `POST /v1/resident-join`, which stamps it with a
server-side time on the resident's `CivicPanelMembership` for that office. It
fills an empty stamp once and never replaces one.

Consent stays per office, on the panel seat, as before. Only the moment it is
asked moves. A resident who signs up with Google, or presses Join while already
signed in, sends no version, and the address step asks for it instead.
`PUT /v1/resident-join/profile` without a version is refused for a seat that
has no consent, so no address is stored that nobody agreed to share.

The sign-up sends Clerk a long random password the resident never sees, then
verifies the email with a 6-digit code on its own screen. The Clerk instance
requires a password because candidates sign in with one.

## Why

Residents dropped off when asked for a password and did not know why we wanted
their address. Asking for consent up front, next to the name and email, says
what joining means before we ask for anything else, and leaves the address step
to ask only for the address.

## Consequences

- Until resident sign-in with a code ships, a resident who signs out can get
  back in only through "forgot password".
- The consent copy and its version live in `app/resident/setup/consentCopy.ts`;
  new wording bumps the version.
