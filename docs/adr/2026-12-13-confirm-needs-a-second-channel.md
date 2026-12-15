---
title: A resident's confirm needs a second channel before it can bind a voter id
status: active
decided_by: [swain]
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
contract shape stays, and `reject` still works, and it is the ONE ending that
writes `User.residentPersonId`: the resident was shown a candidate and said
"That's not me", which is an answer, so the route mints them their own uuid v7
under the write-once guard and the step is settled. Confirming is off, so the
column is never set from a claim, and a match that finds nobody on a first run
writes nothing either: nobody was shown, no answer was given, so the column
stays null and a later visit retries.

The read is closed as well, because refusing the write while still answering
the question would leave the same lookup one request away. The candidate this
route returns is a name the resident typed, plus the street **only** when the
address was the thing that agreed — which is the street the resident typed.
`age` is always `null`, and the candidate carries no internal person id; the
only id on the response is the caller's own `residentPersonId`.

This holds in the house's standing position that nothing unrecoverable is
recorded from evidence the writer supplied about somebody ELSE. It is not a risk
acceptance. Saying "that's not me" makes no claim about who the resident IS, so
it cannot bind them to somebody else's record; it only ends the question.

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

The same reasoning covers the answers that do not claim anybody else. A reject
is not a claim about the voter file — the resident is saying the person offered
is somebody else, and the identity recorded is a fresh id of their own that
names nobody — so it is the one answer this route records. "Nobody in the file"
is different: the resident was never shown a candidate and never answered, so a
mint there would be our guess, not their answer, and would close matching for
every office on the strength of a typo, a maiden name or a recent move. That is
why the first run leaves the column null and only an explicit reject writes it.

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
