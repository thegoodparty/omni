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
contract shape stays, and `reject` still works, and it is the ONE ending that
writes `User.residentPersonId`: the resident was shown a candidate and said
"That's not me", which is an answer, so the route mints them their own uuid v7
under the write-once guard and the step is settled. Confirming is off, so the
column is never set from a claim. (This record's rule that a match finding
nobody writes nothing is superseded: see 2026-12-17, a nobody match mints the
resident's own id. Confirming still stays off.)

The mint-on-reject change (only an explicit reject writes the column, not a
first-run nobody) was approved by swain; the nobody rule was later reversed by
swain.

The read is narrowed, not closed, and this record says what remains. The
candidate this route returns is a name the resident typed (or the voter's first
name only when it is an exact match), `age` is always `null`, `addressLine` is
always `null`, `match` is always `null`, and the candidate carries no internal
person id. The only id on the response is the caller's own `residentPersonId`.
The street is not returned at all: `addressLine` used to carry the voter
file's own `person.address.line1` whenever the address agreed, which is voter
file data the resident did not supply. The fact flags (`match`) are withheld
for the same reason: they would say precisely which of the typed fields agreed.

What remains is `outcome`: a candidate was offered (`verified` or
`needs_confirmation`) versus nobody (`new`). That is an existence signal. A
consented resident can vary their own typed name and address and learn whether
a given name is registered at a given address. We accept that residual risk
because "Is this you?" cannot be asked without it — the screen exists to put
one person in front of the resident. The risk is bounded by the mitigations in
place: the route is rate-limited per account
(`ResidentMatchRateLimitGuard`), confirm is refused, and the response carries
no age, no street, no internal id, and no fact flags. Closing the existence
signal completely means removing the match step until a verified second channel
exists; that is an open question for the product owner, not something this
record decides.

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

The same attacker gets a read for free unless the read is narrowed too. Before
this record the candidate carried `age` and the internal `personId`, so a
resident who typed a stranger's name and address learned whether the name is
registered at that address, how old they are, and an id they could carry into
another endpoint — at no cost, with no corroboration, and repeatably as they
vary the input. That is a voter-file lookup wearing an onboarding step, and a
refused confirm does not stop it. Withholding the age, the street, the fact
flags and the internal id leaves the existence answer the step needs and
nothing more.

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
- **Accept the existence signal silently.** Returning `outcome` without naming
  it as a residual risk would have left this record claiming a closed read that
  the code did not provide. The risk is recorded here instead, with what remains
  and what bounds it.

## Revisit if

A verified second channel exists on the resident path (a verified phone or a
code), at which point `confirm` is re-enabled against it, `confirmable`
becomes a real answer again, and the candidate can show what recognising
somebody actually needs — age and street included — because the answer is
corroborated rather than typed. Also revisit if the resident's address ever
comes from a place we verified rather than from a form field.
