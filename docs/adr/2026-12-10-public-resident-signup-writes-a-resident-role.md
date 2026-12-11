---
title: A public resident sign-up page writes an account and a resident role, never a panel membership
status: active
decided_by: [agent]
date: 2026-12-10
code: []
scope:
  - packages/gp-api/src/join/**
  - packages/gp-api/src/organizations/**
  - packages/gp-api/prisma/schema/organizationMembership.prisma
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/**
supersedes: ['2026-10-23-civic-panel-joins-only-from-resolved-numbers.md']
superseded_by:
---

# A public resident sign-up page writes an account and a resident role, never a panel membership

## Decision

`/join/<officeSlug>` is a public, unlisted page where a resident creates a
GoodParty.org account — email and password, or Google — for one elected
official's office. `POST /v1/join` is authenticated, idempotent, and writes at
most one `OrganizationMembership` with the new `OrganizationRole.resident`; it
never writes any other role, and an owner or an existing member of any role
gets that role back with no row touched. A resident then has one page,
`/resident/<officeSlug>`, naming the office and holding a sign-out.

**The operative rule from bryclevgp's 2026-10-23 decision is unchanged: panel
membership still comes only from a resolved texted number.** This page writes
no `civic_panel` status, no phone number, no consent and no joiner row, so
`civic_panel = member` keeps arriving through `ContactStatusService` and only
from a send recipient or voter-file person. What this supersedes is that
record's sentence **"There is no public join page"** — the sentence, not the
rule behind it. That record's stated reason was that the old page took any
phone number unverified, letting anyone put someone else's number on a panel;
this page accepts no phone number and writes no membership, so the failure it
was written against cannot happen here.

Both endpoints fail closed on the same predicate, evaluated server-side: a real
Serve office (an `eo-` org with an `ElectedOffice`), whose `ManagedCivicPanel`
the official approved and has not stopped, and whose **owner's**
`serve-civic-panel-sign-up` reads on. `paused` stays open — pause holds the
office's text invites, not the panel. There is no per-office switch and no flag
read for the visitor: the rollout follows the office, like every other
organization flag.

The lookup that backs the page is public, so it is cached per slug for 60
seconds and rate-limited per IP (`JoinRateLimitGuard`, mirroring
`SubscribeRateLimitGuard`). The open-office branch reads the owner's rollout
flag, which is a metered Amplitude call on a key every gated route shares, and
an unthrottled loop on one valid slug could drain that budget and fail every
flag closed API-wide. The trade is that enabling or disabling an office's
sign-up takes up to a minute to show. `POST /v1/join` deliberately reads
uncached: it authorises a real membership row and must see a panel the moment it
closes.

## Context

Residents need an account to hear from an official, and the sign-up had to
carry an office-specific destination through email verification and Google
OAuth. Building it on Clerk's standard sign-up (not a bespoke invite ticket)
means one identity for a person who may also be a candidate, a volunteer or a
staff member elsewhere, so the join had to be additive rather than an account
provisioning step.

Adding a role to `OrganizationRole` touches every consumer of the enum.
`@AllowVolunteer()` admitted "any resolved role", so the day the enum grew, a
civic panel member would have been admitted to every volunteer surface — door
knocking, phone banking, contact notes, outreach assignments — with no
assignment to scope them. Audit and hardening in the same change:

- `@AllowVolunteer()` is now an allow-list (`owner | campaignAdmin |
volunteer`); resident is denied.
- `UseEngagementContextGuard` (CRM) and `CanDownloadVoterFileGuard` had their
  own `!== volunteer` denial, which a new role slipped past; both now admit
  staff roles only.
- `listTeam`, `team/stats`, and the HubSpot team-member sync exclude resident
  rows, so a civic panel member never appears as a team member, a role label or
  a stats row.
- `candidateAccess` and the post-auth resolver send a resident to their own
  shell rather than into candidate onboarding, which would create a campaign
  for someone who never asked for one.
- `sortOrganizations` ranks a resident membership last in
  `GET /v1/organizations`, and both resident redirects fire only when *every*
  org the user holds is `resident`. A panel row carries the official's term
  dates, so without this a candidate, volunteer or official who also joined a
  panel could have it sorted ahead of their own org, become the ambient org
  when the cookie was missing or stale, and lose their dashboard. The resident
  shell carries an org switcher for exactly that person.
- `AgentRunRoutesService.requireMembership` admits staff roles only: the
  judge's run routes carry no org guard chain, so a resident could otherwise
  start background agents on dev and previews.
- The org-slug cookie never names a panel (`canBeAmbientOrg`). It is the
  ambient org for every request's `X-Organization-Slug`, so a panel there would
  403 every dashboard call; the pickers navigate to `/resident/<officeSlug>`
  without selecting it.
- A resident becomes staff or a volunteer by being invited: `team/invites` and
  `team/invites/accept` upgrade the resident row to the invited role in place,
  while role change and removal refuse it as not a team member.

## Alternatives rejected

- **A `CivicPanelJoiner`-style row keyed by phone.** Needs a phone number, which
  is exactly the unverified-number hole the 2026-10-23 record closed.
- **A Clerk invitation ticket per resident.** Persistence would live in Clerk
  metadata, nothing would be idempotent, and an existing user's role could be
  overwritten by a re-used link.
- **Reusing the `volunteer` role.** A volunteer is a work surface with
  assignments; a resident has none, and the two would be indistinguishable in
  the team list, the CRM sync and every guard.
- **A per-office sign-up switch.** One more thing to set per office, when the
  approved, unstopped panel plus the org flag already says whether the office
  is open.

## Revisit if

Residents get a real product surface (a survey, a message thread), which would
make their role something more than a marker; or the panel should accept a
sign-up without a panel having been approved.
