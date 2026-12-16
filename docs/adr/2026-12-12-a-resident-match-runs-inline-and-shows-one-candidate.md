---
title: A resident's match runs inline, shows one candidate, and never blocks onboarding
status: active
decided_by: [swain]
date: 2026-12-12
code: ['#4503']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/src/peopleDb/databricks/contactUploadMatchSql.util.ts
  - packages/gp-api/src/contactUploads/util/contactUploadMatching.util.ts
  - packages/contracts/src/residentJoin/**
  - packages/gp-webapp/app/resident/setup/**
supersedes: []
superseded_by:
---

# A resident's match runs inline, shows one candidate, and never blocks onboarding

## Decision

A resident's address is matched against the voter file **inline, in the
request**, through the same statement and scoring the Import contacts job uses
(`buildContactUploadMatchSql` via `VoterQueryService.matchContactUploadRows`,
one row per call). The result is **at most one candidate**, shown on one screen
and answered there. `User.residentPersonId` is the column the answer belongs in
and **only one answer writes it: an explicit reject** (see
`2026-12-13-confirm-needs-a-second-channel`). Confirm is disabled until a
verified second channel exists, and a first run that finds nobody is not an
answer, so both leave it null.

Three outcomes are visible to the resident: `verified` (name plus one hard
identifier, unique candidate), `needs_confirmation` (a single candidate worth
showing: a name alone, a nickname, or a prefix), and `new` (nobody to show, and
nothing written). **Rejecting answers `new` and mints the resident's own id**:
the card showed them somebody and they said "that's not me", which is an answer
to a question we asked, so the column is recorded write-once and the step is
settled. A mint on the no-candidate ending would be our guess, not their
answer: nobody was shown, so the column stays null and a later visit retries.
`outcome: 'unavailable'` is the fourth answer: nothing was written, and the
resident continues to the shell with the step retryable.

Two asymmetries in the import statement are fixed for this path only, behind
`strictAddress`: the house number is normalized symmetrically (letter suffix
included, so `123A` agrees with `123A`) and the street name is compared whole
instead of by first-token prefix (so `Oak St` does not agree with
`Oakwood Ave`). The import path keeps its existing predicate, so no existing
import's result changes.

The name gate is the import engine's, kept rather than relaxed: last name equal
and first name near-exact before phone or address counts. There is deliberately
no any-two-of-three rule — address and phone agreeing under a different surname
is a co-resident, not the same person.

The step shows the candidate's name and nothing else from the voter file:
`age`, `addressLine` and the `match` fact flags are all withheld, and the
candidate carries no internal person id. See `2026-12-13-confirm-needs-a-second-channel`
for the residual existence signal `outcome` still carries and why it is
accepted.

The step is a step in the setup page's own stepper (`SETUP_STEPS`), not a URL,
because `/resident/setup/<officeSlug>` is already one page with a gate and a
step model behind it (see 2026-12-12, "`/join/<officeSlug>` is the only public
resident path"). It runs after address and consent for THIS office, because the
match reads the address that step stores.

## Context

The resident is on the screen waiting for the answer, which rules out a
background job and rules in a budget. The statement's own ceiling is 60s and a
cold warehouse resume eats 10-20s of it, so the read gets
`RESIDENT_MATCH_TIMEOUT_MS` (15s default) and every failure — no district, no
warehouse, over budget — ends in `unavailable` rather than an error, with
nothing written. Onboarding is not a place to hold someone on a 502, and it is
not a place to stamp a made-up identity either: a write on a failed district
read would be permanent, because the column is write-once and global.

Only a candidate that outscores every other can be verified. A tie is shown so
the resident can say "that's not me", but binding the wrong half of a Sr/Jr
pair to a `@unique` column would lock the right one out.
`2026-12-13-confirm-needs-a-second-channel` disables confirm entirely until a
verified second channel exists, so no candidate is claimable today.

One candidate, not a ranked list, because the question on the screen is "Is
this you?". Asking a resident to pick a stranger out of their neighbours is a
worse question than asking them to recognise one person, and a list of
candidates is exactly the ambiguity the import review UI has to handle and this
flow does not.

`residentPersonId` is on `User`, not on a per-office row, because it is one
identity: the same human is the same voter in every district. A resident who
joins a second office is therefore never asked again once the column is
recorded — the match answers `settled`.

## Alternatives rejected

- **A background job that writes the match later.** The resident would land on
  a shell that cannot say who they are, and the one moment they could have
  confirmed the match would have passed.
- **Writing `contact_upload_match` for the resident.** The table requires a
  parent `ContactUpload`, and minting one for a single resident would put them
  into the org's overlay reads and the Import history as an import that never
  happened.
- **A second scoring model for residents.** Two models would drift, and the
  import engine's is already the one the product trusts.
- **Tightening the import path's address predicate too.** It changes results
  for existing users, which this change has no reason to do; the flag keeps the
  stricter rule where it is needed.
- **Failing the request when the warehouse is down.** The resident cannot fix
  it and nothing about the step is irrecoverable.
- **A `/resident/setup/<officeSlug>/match` route.** The setup page already owns
  the step model and the consent gate; a path per step would repeat both.

## Revisit if

Matching turns out to need more than one candidate per account (for example a
district history, which `residentPersonId`'s `@unique` would forbid), or the
import path wants the strict address predicate too.
