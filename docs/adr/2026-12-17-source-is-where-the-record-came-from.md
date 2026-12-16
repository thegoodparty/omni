---
title: ContactSource is where the record came from, and ContactIsNew is derived from it
status: active
decided_by: [swain]
date: 2026-12-17
code: []
scope:
  - packages/gp-api/src/peopleDb/databricks/databricksVoterSql.util.ts
  - packages/contracts/src/people/ContactsStats.schema.ts
  - packages/contracts/src/people/Person.schema.ts
  - packages/contracts/src/people/PeopleFilters.schema.ts
supersedes:
  - 2026-12-12-residents-join-the-people-read-as-their-own-provenance.md
superseded_by:
---

# ContactSource is where the record came from, and ContactIsNew is derived from it

## Decision

`ContactSource` is the create source of a record and the only provenance
concept the product has:

- `l2` — the voter file holds the person. A sign-up or import that matched an
  L2 record is still `l2`.
- `imported` — we minted the person id from a contact upload.
- `residentSignup` — we minted the person id from a civic panel sign-up.

The source is decided after the FULL OUTER JOIN, because it depends on whether
a base L2 row exists:
`CASE WHEN b.id IS NOT NULL THEN 'l2' WHEN o.is_resident THEN 'residentSignup' WHEN o.is_new THEN 'imported' ELSE 'l2' END`
(each arm narrowed by `residentLayer` / `overlayUploads`).

`ContactIsNew` is derived from it — `source <> 'l2'` — and is no longer a fact
of its own. "Not in your voter file" is `source === 'l2'` in the UI, and the
`source` filter's `imported` value now includes resident sign-ups while
`residentSignup` selects only the sign-ups that minted the id.

`residentSignupCount` is removed: the Serve Source filter pill that read it is
gone, and resident sign-ups count in `newContactsCount` through the derived
`ContactIsNew`.

## Context

`ContactIsNew` used to be the upload fold's `is_new` and independent of
`ContactSource`, so a resident who matched an L2 voter was `isNewContact: false`
while `source` said `residentSignup`, and the two could disagree. That forced
every count and filter to decide which of the two it meant, and a matched
resident was neither a voter-file person nor a new contact in the filters.

The user (swain) decided a record's provenance is where it was created, not
what matched it later, and that the derived flag is the only new-contact fact.

## Alternatives rejected

- **Keep `ContactIsNew` as its own column.** Two facts about the same person
  that can contradict each other, and a third filter state no filter can
  express alongside `voterFile`.
- **A separate `residentSignupCount` stat.** Duplicates what the derived
  `ContactIsNew` already counts; the list builder shows no Serve Source pill.

## Revisit if

A resident sign-up can be added to a person the voter file holds without a
match, or a record can have more than one create source.
