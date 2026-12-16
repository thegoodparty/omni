---
title: A public resident sign-up page writes an account and a resident role, never a panel membership
status: superseded
decided_by: [agent]
date: 2026-12-10
code: ['#4464']
scope:
  - packages/gp-api/src/residentJoin/**
  - packages/gp-api/src/organizations/**
  - packages/gp-api/prisma/schema/organizationMembership.prisma
  - packages/gp-webapp/app/join/**
  - packages/gp-webapp/app/resident/**
supersedes: ['2026-10-23-civic-panel-joins-only-from-resolved-numbers.md']
superseded_by: 2026-12-15-resident-membership-lives-on-the-civic-panel.md
---

# A public resident sign-up page writes an account and a resident role, never a panel membership

## Decision

`/join/<officeSlug>` is a public, unlisted page where a resident creates a
GoodParty.org account — email and password, or Google — for one elected
official's office. `POST /v1/resident-join` is authenticated, idempotent, and
writes at most one `OrganizationMembership` with the new
`OrganizationRole.resident`; it never writes any other role, and an owner or an
existing member of any role gets that role back with no row touched. A resident
then has one page, `/resident/<officeSlug>`, naming the office and holding a
sign-out.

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

The lookup that backs the page is cached per slug for 60 seconds in-process.
That cache is what keeps a repeat view off the owner's metered Amplitude flag
read, and it is the only protection either route carries: **neither
`GET /v1/resident-join` nor `POST /v1/resident-join` is rate limited, by
decision.** The trade is that enabling or disabling an office's sign-up takes up
to a minute to show. `POST /v1/resident-join` deliberately reads uncached: it
authorises a real membership row and must see a panel the moment it closes.

**A resident is not convertible to staff or a volunteer from the team UI.** The
resident row sits on the `(organizationSlug, userId)` unique key but is hidden
from `listTeam`, so inviting a resident as a volunteer or campaign manager
returns the ordinary 409 "already a member" and role change or removal 404s as
"not a member". That is the accepted product decision, not a gap: the team view
and the team operations describe the same set of people, and a panel member is
not in it. The role-change denial is what closes the last conversion path —
without it a `PATCH team/members/:userId` would turn a panel row into a
volunteer or manager without an invite.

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
  `GET /v1/organizations`, and both resident redirects fire only when _every_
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
- `syncRemovalToHubspot` counts only non-resident rows, so a panel membership
  cannot keep `team_role` alive on a removed member's HubSpot contact, and
  `OutreachAssignmentService` refuses a resident as an assignee so the
  manager-only route cannot be used to learn who holds a panel row.
- `OutreachAssignmentService.listAssigneeDetails` drops an assignment whose
  assignee holds a resident row rather than only omitting them from the role
  map: the map's fallback reads a missing userId as the OWNER.
- The phone step is exempted only for an account that actually holds a panel
  (`isResidentOnly && length > 0`); a brand-new zero-org account still collects
  a phone, while the team-invite probe keeps its zero-org-inclusive value.
  `residentOnlySlug` is declared outside the resolver's `try` so its catch
  sends a resident to their shell instead of into candidate onboarding.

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
- **Rate limiting the public lookup.** Considered and rejected: the per-slug
  cache already keeps Amplitude off the hot path, and the paths carry no
  limiter by decision.
- **Upgrading a resident row in place on invite/accept.** Considered and
  rejected: inviting a resident is meant to 409, since the team view and the
  team operations are the same set of people.

## Revisit if

Residents get a real product surface (a survey, a message thread), which would
make their role something more than a marker; or the panel should accept a
sign-up without a panel having been approved.
