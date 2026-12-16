---
title: Residents join the people read inside the existing overlay, as their own provenance column
status: superseded
decided_by: [swain]
date: 2026-12-12
code: ['#4587']
scope:
  - packages/gp-api/src/peopleDb/databricks/databricksVoterSql.util.ts
  - packages/gp-api/src/peopleDb/services/peopleDataset.service.ts
  - packages/gp-api/src/peopleDb/query/peopleDataQuery.ts
  - packages/gp-api/src/peopleDb/voter.select.ts
  - packages/contracts/src/people/Person.schema.ts
  - packages/contracts/src/people/PeopleFilters.schema.ts
supersedes: []
superseded_by: 2026-12-16-people-reads-join-the-federated-tables-directly.md
---

# Residents join the people read inside the existing overlay, as their own provenance column

## Decision

A Serve office whose residents signed themselves up for its civic panel gets
them in the **same** overlay join the imported contacts use:
`contactOverlayTable` in `databricksVoterSql.util.ts` is the one seam, the join
walks `civic_panel_membership` -> `managed_civic_panel.organization_slug` to
`user.resident_person_id`, and every builder — plus the agent's `people_data`
relation — reads it there. No second table, no UNION.

Provenance is a **new column**, `ContactSource = 'l2' | 'imported' |
'residentSignup'`, projected from the view and defaulting to `'l2'`, rather
than a third state of `ContactIsNew`. A per-field source gains
`{ kind: 'resident_signup' }`, deliberately without an office slug.

## Context

A resident signing up is, overwhelmingly, already an L2 voter: the onboarding
flow matches them against the file and records the match. Reusing
`ContactIsNew` for them would therefore set a flag that drives three separate
things off a false premise — the "not in your voter file" labels, a NULL
`Registered_Voter`, and Win's new-contact counts — and the record would read as
a fabricated person.

`ContactIsNew` also cannot express the third case in a filter: `voterFile` and
`imported` are the two halves of one exhaustive split, so a resident who is an
L2 voter is `voterFile` there. A separate column is the only shape where a
resident is in the voter file _and_ a resident sign-up at once, which is what
they are.

The office is on the membership row, not on the field: a field-level office
slug would leak one office's affiliation onto a person another office can read,
and the provenance claim ("this came from their sign-up") does not need it.

## The join carries two switches, not one

The resident layer and the import overlay are gated by **different** feature
flags. A Serve office can have residents with `serve-import-contacts` off, so
controlling the shared join with a single "overlay" bit hands it data it may
not read: an uploaded phone number that wins over L2's, a person only an
import added, a record labelled `imported`. `PeopleDataset` therefore carries
`overlayUploads` and `residentLayer` separately, and `contactOverlayTable`
restricts the overlay side to `contact_source = 'resident_signup'` when
`overlayUploads` is absent. Without it, upload-first columns project L2 alone
(no `coalesce` fallback), `Email` and `ContactIsNew` project their empty
values, and `ContactSource` never says `imported`.

The upload marker every "how many did I upload" answer keys on is
`o.id IS NOT NULL AND contact_source <> 'resident_signup'`, not mere presence
of a view row: a resident has an id there too, and would otherwise be counted
as an uploaded contact.

The view carries **one row per `(organization_slug, id)` across both layers**,
the way it already folds a person's upload rows into one. A person the office
both imported and holds as a resident is common — residents are usually L2
voters — and gp-api's join does no dedup of its own: a second row for the same
`id` would double every count, fold a person twice into a page, and let
`ContactSource` say either value arbitrarily. Precedence on that folded row is
the view's, not this join's.

## The join is gated exactly like imports

Databricks caches no federated query, so a join opened on a class of orgs that
mostly have nothing to add makes every read run in full — ENG-11574, where the
import overlay's cache hit rate fell from about 90% to about 15% and reads
queued for up to a minute. `PeopleDatasetService.hasResidentLayer` is a live,
indexed existence check that mirrors `hasImportedContacts`, and an office with
no matched residents reads the plain table. It asks for a `CivicPanelMembership`
on the office's `ManagedCivicPanel` whose user carries a `residentPersonId`,
because the view keys a resident row by that column: a panel whose seat holders
have none contributes no row, and opening the join for them would buy the
ENG-11574 regression for nobody. Behind it, the env switch
`PEOPLE_DBX_RESIDENT_LAYER` (off everywhere) holds the whole layer back until
gp-data-platform ships the view column: referencing a column the view lacks
fails every joined read, so the code lands ahead of the dbt change and the
switch is what turns it on, and back off if it goes wrong.

## Alternatives rejected

- **A second view or a second table per org.** Two seams to keep in step, and
  the "which table does this read use" decision (`PeopleDataset`) would have to
  say two things at once. The single join is what makes one `resolveDistrict`
  change reach every consumer.
- **`is_new` / `ContactIsNew` for a resident.** Mislabels a voter, NULLs their
  registration, and inflates Win's new-contact counts; see Context.
- **An office slug on the field source.** Leaks affiliation across offices.
- **Joining unconditionally for every Serve office.** Exactly the ENG-11574
  regression, and the reason the import join is conditional.

## Revisit if

The resident layer and the import overlay ever need different merge rules, or
a resident can belong to an office without a matched civics Person.
