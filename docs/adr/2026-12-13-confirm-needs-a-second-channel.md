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
contract shape stays, and `reject` still works — but it writes nothing either.
No ending of this route writes `User.residentPersonId` today: the column exists
for the confirm path, and confirm is off, so the id stays null until a second
channel can corroborate the answer.

The read is closed as well, because refusing the write while still answering
the question would leave the same lookup one request away. The candidate this
route returns is a name the resident typed, plus the street **only** when the
address was the thing that agreed — which is the street the resident typed.
`age` is always `null`, and the candidate carries no internal person id; the
only id on the response is the caller's own `residentPersonId`.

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

The same attacker gets a read for free unless the read is closed too. Before
this record the candidate carried `age` and the internal `personId`, so a
resident who typed a stranger's name and address learned whether the name is
registered at that address, how old they are, and an id they could carry into
another endpoint — at no cost, with no corroboration, and repeatably as they
vary the input. That is a voter-file lookup wearing an onboarding step, and a
refused confirm does not stop it.

The same reasoning covers the answers that do not claim anybody. "Nobody in the
file" and "that's not me" are derived from the same typed fields, and writing
either would stamp a random id on a write-once, `@unique`, global column that is
indistinguishable from a real match — a typo, a maiden name or a recent move
would end that resident's matching for every office. So those answers write
nothing too, which keeps the next visit a fresh attempt.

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
- **Keep disclosing age behind the refused confirm.** "It cannot be claimed"
  answers the write, not the read: the attacker never needed the claim, only
  the answer. Withholding costs the card nothing it cannot get from the resident
  later, once a channel can corroborate them.

## Revisit if

A verified second channel exists on the resident path (a verified phone or a
code), at which point `confirm` is re-enabled against it, `confirmable`
becomes a real answer again, and the candidate can show what recognising
somebody actually needs — age and street included — because the answer is
corroborated rather than typed. Also revisit if the resident's address ever
comes from a place we verified rather than from a form field.
