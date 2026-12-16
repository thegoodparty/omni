---
title: A resident belongs to an office's civic panel, not to the organization
status: active
decided_by: [swain, danpelota]
date: 2026-12-15
code: ['#4575']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/src/organizations/**
  - packages/gp-api/prisma/schema/civicPanelMembership.prisma
  - packages/gp-api/prisma/schema/organizationMembership.prisma
  - packages/gp-api/prisma/schema/managedCivicPanel.prisma
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/**
  - packages/gp-webapp/app/shared/organizations/**
  - packages/contracts/src/residentJoin/**
supersedes:
  - 2026-12-10-public-resident-signup-writes-a-resident-role.md
  - 2026-12-12-resident-address-per-user-consent-per-office.md
superseded_by:
---

# A resident belongs to an office's civic panel, not to the organization

## Decision

A resident's seat is a `CivicPanelMembership` row on the office's
`ManagedCivicPanel` (`@@id([civicPanelId, userId])`), never an
`OrganizationMembership` with a `resident` role. The `resident` role and the
`OrganizationMembership` consent columns are no longer written; they are dropped
in the contract release (see below). The `consentVersion` / `consentAcceptedAt`
columns move onto the panel membership with the same nullable meaning ("null =
this panel has no consent yet").

**`ManagedCivicPanel` is unchanged.** It keeps `organizationSlug @unique`, one
panel per office, and every column and status. Panels that span several
organizations are a later change; moving the membership key onto the panel is
what makes that change leave every resident untouched.

**Two releases, additive then contract.** This release creates
`civic_panel_membership` and backfills every existing `resident` row onto its
office's panel (consent included). It leaves the old `resident` enum value, the
`organization_membership` consent columns and the legacy rows in place, because
a task from the previous release keeps serving for the drain window and names
every mapped column in its SELECTs. A follow-up PR, once this is live in prod,
re-runs the backfill (an old task can write a `resident` row during the drain),
audits any orphaned row, then drops the columns and rebuilds the enum without
`resident`. A resident row with no `managed_civic_panel` is left untouched by
the backfill rather than aborting a boot-time migration over it.
`20261216040000_restore_resident_enum_and_consent_columns` is a no-op on a
fresh database and restores the enum value and the consent columns on any
database that took an earlier, destructive cut of that migration (a PR preview
of this branch did). `20261216050000_civic_panel_membership_composite_key` does
the same for the panel membership's composite primary key: an earlier cut gave
the table a surrogate `id` and a separate unique index, and a database that
already applied it never re-runs the rewritten `CREATE TABLE`.

The public resident routes and URLs are unchanged (`/join/<officeSlug>`,
`/resident/setup/<officeSlug>`, `/resident/<officeSlug>`, and
`GET|POST /v1/resident-join`, `GET|PUT /v1/resident-join/profile`).

A resident now holds no organization membership at all, so every branch that
existed only to keep a `resident` org membership out of an organization surface
is gone rather than kept: the role guard allow-list, the org-list rank, the team
list/stats filters, the outreach-assignee exclusions, and the org route denial.
`resolveRole` answers "no membership" for a legacy `resident` row too, so a
resident is denied every org, campaign and volunteer route as a stranger is. The
transitional `isTeamRole` guard in `crmTeamMembers.service.ts` stays only until
the contract migration removes the enum value. `GET /v1/resident-join/panels` is
the one signal that tells a resident-shaped zero-org account apart from a
brand-new signup for the post-auth redirect, the invite probe and the phone-step
exemption.

This narrows the 2026-12-12 consent record: consent is still per office and the
address is still per user on `ResidentProfile`; only the row holding the consent
moved, from the office's `OrganizationMembership` to the office's
`CivicPanelMembership`. The 2026-12-10 record's "a resident role is written"
decision is superseded; its public page and gate rules are unchanged.

## Context

`OrganizationMembership.role = 'resident'` made a panel subscriber an org team
member. Every consumer of `OrganizationRole` had to special-case the value: the
org list ranked it last so a panel could not become a default org, the team
list and stats filtered it out, the HubSpot sync counted only non-resident rows,
the outreach assignment refused it as an assignee, and the org-slug cookie had
to refuse it as the ambient org. A resident belongs to the panel they joined,
and a panel that later spans several organizations is already planned — on the
org key every one of those special cases would have to be redone.

The active-org cookie no longer needs a resident exception either: a resident
office is not in the org list at all.

## Alternatives rejected

- **Keep `OrganizationRole.resident` and add the panel membership alongside.**
  Two keys for one relationship, and every guard keeps a value it has to deny.
- **Key the panel membership on `organizationSlug` instead of the panel id.**
  Repeats the same mistake one table over: a multi-org panel would still belong
  to one organization.
- **Do the multi-org panel in the same change.** Out of scope; leaving
  `ManagedCivicPanel`'s org keying alone is what keeps this a membership move.

## Revisit if

A panel spans several organizations (the panel key already supports it), or a
resident gains a real product surface beyond one shell page.
