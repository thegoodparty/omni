---
title: A resident's confirm needs a second channel before it can bind a voter id
status: active
decided_by: [agent]
date: 2026-12-13
code: ['#4514']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: []
superseded_by:
---

# A resident's confirm needs a second channel before it can bind a voter id

## Decision

`POST /v1/resident-join/match` refuses `decision: 'confirm'` with a 400, and
`ResidentMatchResponse.confirmable` is always `false`. The route stays, the
contract shape stays, and the offer is unchanged: the candidate is still shown,
still with the facts that agreed, and `reject` still works and still mints. Only
the write that would bind a pre-existing voter id is refused.

This holds in the house's standing position that nothing unrecoverable is
written on evidence the writer supplied. It is not a risk acceptance.

Confirming turns back on when the flow can check a second channel the resident
does not type here — a verified phone number or a code — which is its own PR.
The refusal is the placeholder until then, not a permanent answer.

## Context

The match compares a row built from what the resident typed: their own editable
`User.firstName`/`lastName` and the address they entered on the setup page.
`matchRowOf` sends no phone, so `phoneAgrees` is always false and the gate
reduces to "the first name is not a typo and the typed address agrees".

Both halves are public voter-file data sitting next to each other. Anyone can
join any office's panel, give that office consent, and enter a target voter's
name and street. The match then offers that voter as a strong candidate, and a
confirm writes `User.residentPersonId` — write-once, `@unique`, and global
across every office — to the wrong account. The real voter's own confirm then
hits the unique constraint and returns `unavailable` with no way back, because
nothing in the product can undo the binding.

A wrong claim that is permanent and unrecoverable is worse than a button that is
not there. The step's whole value is that a resident tells us who they are; a
button that cannot tell a resident from someone who typed their name is not
earning that.

`strictAddress` makes the comparison stricter but does not make it evidence:
it narrows which strings agree, not who is asking.

## Alternatives rejected

- **Require phone agreement.** The resident path collects no phone, so this
  makes every candidate unconfirmable by a worse route and leaves the confirm
  code dead.
- **Collect and verify a phone (SMS code) in this PR.** The right end state, and
  it is a new field, a new verification flow, a contract change and a migration.
  It does not belong in the PR that adds the step.
- **Accept the risk and record it.** The consequence is an unrecoverable write
  to someone else's identity. That is a decision for the human who owns the
  product, not something an agent records on their behalf.
- **Remove the confirm route.** A later PR is additive if the route and the
  contract stay; removing and re-adding them churns the contract for no gain.

## Revisit if

A verified second channel exists on the resident path (a verified phone or a
code), at which point `confirm` is re-enabled against it and `confirmable`
becomes a real answer again. Also revisit if the resident's address ever comes
from a place we verified rather than from a form field.
