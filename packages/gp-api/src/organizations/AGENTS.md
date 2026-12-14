# Organizations Module

`Organization` is the shared authorization root across Win (campaign) and
Serve (elected office) — every org-scoped route resolves via the
`X-Organization-Slug` header, never a campaign/electedOffice id directly.

This module is also the server home of **Team accounts** (feature brief
ClickUp 86ajk6225; TDD doc `2ky4jq2q-104653`, implementation notes
`2ky4jq2q-104673`): Phase 1 (ENG-10816) shipped owner + campaignAdmin,
Phase 1.5 (ENG-11044) the volunteer role and outreach assignments, and
Phase 2 (ENG-11074) per-member results roll-ups. Webapp
counterparts: `app/dashboard/team/` (team page — has its own `AGENTS.md`),
`app/team-invite/` (acceptance screen), `app/volunteer/` (the reductive
volunteer shell), `app/dashboard/outreach/` (assign UI).

## Roles and membership

`OrganizationRole` (Prisma enum): `owner | campaignAdmin | volunteer |
resident`. The owner is `Organization.ownerId` — it never gets an
`OrganizationMembership` row, only a fallback. Everyone else's role lives in
`OrganizationMembership` (`@@unique([organizationSlug, userId])`).

**`resident` is not a team role.** A resident signed up on a Serve office's
public `/join/<officeSlug>` page to hear from that official (`src/residentJoin/`,
ADR `2026-12-10-public-resident-signup-writes-a-resident-role.md`). They hold no
seat, no assignment, no campaign and no dashboard: their home page is
`/resident/<officeSlug>`. Membership rows are still created only by the
invite/accept paths plus `POST /v1/resident-join`, and the resident-join route
can write no role but `resident`.

**A resident is not convertible to staff or a volunteer from the team UI, by
decision.** The row sits on the `(organizationSlug, userId)` unique key but
`listTeam` hides it, so `POST team/invites` returns the ordinary 409 "already a
member" for a resident, `POST team/invites/accept` refuses a resident row with a
409, and `changeMemberRole` / `removeMember` 404 them as "not a member". The team
view and the team operations describe the same set of people, and a panel member
is not in it. `syncRemovalToHubspot` counts only non-resident rows, so a panel
membership cannot keep `team_role` alive on a removed member's contact.

**A resident row carries its office's consent.** `consentVersion` and
`consentAcceptedAt` are null for every team role and for a resident who has not
finished setup; they are written only by `PUT /v1/resident-join/profile`, for
the caller's own row. The address stays on `ResidentProfile`, one per user (ADR
`2026-12-12-resident-address-per-user-consent-per-office.md`).

**The active-org cookie never names a panel.** The org-slug cookie is the
ambient organization for every request's `X-Organization-Slug`, and a resident
row opens no org-scoped route, so naming it 403s the whole dashboard. The webapp
enforces this with `canBeAmbientOrg` (`app/shared/organizations/resolveOrgSlug.ts`):
`resolveOrgSlug` skips a panel even when the cookie names one, `OrganizationProvider`
resolves and writes only an org that can be ambient, and both switchers
(`OrganizationPicker` and the resident shell's) navigate to
`/resident/<officeSlug>` without calling `setSelectedSlug`. Every elected-office
predicate filters with it too — a panel is an `eo-` org carrying an
`electedOfficeId`, so an unfiltered `find((o) => o.electedOfficeId)` picks it and
writes its slug on a serve deep link (`post-auth-redirect`, `serveAccess`,
`serve/onboarding`). A panel is somewhere you visit, never where the account
lives.

**A resident-only account skips the phone step and, if its invite can be
accepted, still gets that invite.** Residents sign up at `/join/<officeSlug>`
with no phone by design, so `needsPhoneStep` is exempted for an account that
actually holds a panel — every org `resident` AND at least one
(`post-auth-redirect`). A brand-new zero-org account is also "every org is
resident" but holds none, so it still collects a phone. The `/team/invites/mine`
probe uses the zero-org-inclusive test instead, so it runs for both cohorts — a
resident has one panel membership, so a `length === 0` test would skip exactly
the people an invite can still apply to. gp-api answers `null` for an invite
naming the org the caller is already a resident of (see Team endpoints), so that
probe can no longer send a resident to an accept screen that must fail.

**A resident membership never becomes the ambient org of an account that has
anything else.** The row lives on somebody else's office, so
`sortOrganizations` ranks it behind every other org in `listOrganizations`: the
webapp selects the first entry when the org-slug cookie is missing or stale, and
promoting the panel there is what once redirected a candidate, volunteer or
official away from their own dashboard with no way back. Building on that, the
webapp only treats "resident" as the whole account when **every** org the user
holds is `resident` (`residentOnlyOfficeSlug`) — both the post-auth resolver and
the `/dashboard` gate read that, and the resident shell carries an org switcher
(`ResidentOrgSwitcher`, the shared picker's rule in `orgHomePath`) so a
multi-org person can move between the panel and their own home.
`OrganizationMembershipService.resolveRole(slug, userId)` is the one place
that knows both shapes: owner match first, else a membership lookup.

Guards (in `guards/` + `decorators/`), chained in this order by
`@UseOrganization()`:

1. `UseOrganizationGuard` — reads the header, resolves a role via
   `resolveRole`, attaches `request.organization` / `request.organizationRole`
   for any resolved membership (owner, `campaignAdmin`, or `volunteer`), and
   404s only when no org/role resolves at all. It doesn't gate on role —
   that's the next guard's job.
2. `OrganizationRoleGuard` — reads `request.organizationRole` and enforces
   the team-role line: default posture is owner-or-campaignAdmin;
   `@OwnerOnly()` restricts to the owner; `@AllowVolunteer()` admits owner,
   `campaignAdmin` or `volunteer` — an explicit allow-list, so `resident` is
   denied. Never widen it to "any resolved role": a role added to the enum
   would otherwise open every volunteer surface at once (see "Adding a
   role" below).

`UseCampaignGuard` (chained by `@UseCampaign()`) follows the same division:
it resolves and attaches, `OrganizationRoleGuard` enforces. Two other
guards behind `X-Organization-Slug` — `UseEngagementContextGuard` (CRM) and
`CanDownloadVoterFileGuard` — keep their own permanent volunteer denial
instead of deferring to `OrganizationRoleGuard`; see their own comments.

`@ReqOrganization()` / `@ReqOrganizationRole()` inject what the guard
attached. Read `@UseOrganization()`'s JSDoc before changing the chain order —
`OrganizationRoleGuard` only means anything after the scoping guard runs.

**Role vocabulary is locked.** UI labels for the enum keys are `owner` →
"Owner", `campaignAdmin` → "Campaign Manager", `volunteer` → "Volunteer"
(the webapp's `app/dashboard/team/team.util.ts` `ROLE_LABELS` is the one
source). Never "Admin" (reserved for GoodParty staff, whose access is a
machine token rather than a role on this enum — the collision confuses support
conversations) and never "Candidate" (the account creator isn't always the
candidate).
User-facing strings gp-api itself emits (the member-added email) follow the
same labels.

## Team endpoints (`team.controller.ts` + `services/organizationTeam.service.ts`)

Membership rows are created in exactly three places: the invite endpoint (for
an email with an existing account), the accept endpoint (everyone else, via a
Clerk invitation), and `POST /v1/resident-join` (`src/residentJoin/`, which
writes only `resident`, never overwrites an existing role, and is idempotent).
No other code path may create one.

## Adding a role to `OrganizationRole`

The enum's consumers are not all `if (role === 'volunteer')`. Before adding a
role, audit these and decide each one explicitly:

- `OrganizationRoleGuard` — `MANAGER_OR_ABOVE` and the `@AllowVolunteer()`
  allow-list. A new role is denied by both until someone opts it in.
- `UseOrganizationGuard` — a resolved role is attached for
  `OrganizationRoleGuard` to rule on, EXCEPT that a non-team role resolves as
  "no organization" under `continueIfNotFound`. A route that degrades an
  unusable slug to no org (`@UseOrganization({ continueIfNotFound: true })`,
  e.g. `GET /v1/experiment/variants`) would otherwise 403 every call for the
  role instead of running with the user's own context.
- `AgentRunRoutesService.requireMembership` — the judge's run routes carry no
  `@UseOrganization()` chain, so this is their only role line; it admits staff
  roles (`isManagerOrAbove`) and 404s everyone else.
- `UseEngagementContextGuard` (CRM) and `CanDownloadVoterFileGuard` — they
  resolve a role themselves and admit staff roles only.
- `ContactNoteVolunteerAccessService`, `PhoneBankingAccessService`,
  `assertVolunteerAssignedToOutreach` and `ConstituentFeedbackService` — these
  are keyed on `=== volunteer` on purpose (they scope a volunteer to their own
  assignments), so a new non-staff role is not scoped by them; the guard above
  is what keeps it out.
- `OutreachAssignmentService.assignValidated` / `listAssigneeDetails` — a
  manager-only assign route, so it resolves the assignee's role itself rather
  than inheriting a guard. A non-team role gets the same 422 a non-member gets,
  so the route cannot be used to learn who holds one.
- `OrganizationTeamService.listTeam` / `TeamStatsService` /
  `CrmTeamMembersService` — a role that is not a team seat must be excluded
  from all three, or the owner gets controls and CRM labels that do not apply.
- `OrganizationsService.viewerRole` / `listOrganizations` — the org list is the
  webapp's one source for a viewer's own role, so a new role shows up there
  first. `sortOrganizations` ranks by that role: a `resident` membership
  (a row on somebody else's office, carrying that office's term dates) ranks
  last so it can never become the user's default org and strand them on a page
  that is not their account.
- `ROLE_LABELS` in `gp-webapp/app/dashboard/team/team.util.ts` is the one UI
  vocabulary for team roles; a non-team role needs no label there.

| Method | Path                   | Auth                                       |
| ------ | ---------------------- | ------------------------------------------ |
| GET    | `team`                 | `@UseOrganization()`                       |
| GET    | `team/stats`           | `@UseOrganization()`                       |
| POST   | `team/invites`         | `@UseOrganization()`                       |
| DELETE | `team/invites/:id`     | `@UseOrganization()`                       |
| GET    | `team/invites/mine`    | session only, NOT org-scoped               |
| POST   | `team/invites/accept`  | session only, NOT org-scoped               |
| PATCH  | `team/members/:userId` | `@UseOrganization()` + `@OwnerOnly()`      |
| DELETE | `team/members/me`      | `@UseOrganization()` + `@AllowVolunteer()` |
| DELETE | `team/members/:userId` | `@UseOrganization()` + `@OwnerOnly()`      |

**`POST team/invites` is Team-plan gated (ENG-11687, ENG-11709).** One method,
`TeamController.getInviteBlockReason`, returns why an org can't invite, and both
`POST team/invites` (throws) and `GET team` (fills `invites: { allowed, reason }`)
call it, so the webapp renders what the route enforces. Order: `eo-` org
(`ELECTED_OFFICE`, 400), test org (`TEST_ORGANIZATION`, 409), then with
`win_per_campaign_pricing` on (read for the org owner, never the viewer) a
campaign with `createdAt >=` the flag's `on` payload `{ teamGateStart: <ISO date> }`
(set in Amplitude, no deploy) and `plan !== 'team'` (`TEAM_PLAN_REQUIRED`, 403
body `{ code, message }`; `planEndedAt` is ignored). One
`FeaturesService.getFeatureWithPayload` call returns the enabled state and the
payload. Older campaigns, a missing or malformed payload, Serve orgs and flag
off are untouched.

**`DELETE team/members/me` is self-removal (ENG-11137).** Any member —
volunteer or manager — can leave; it reuses `removeMember` with the caller
as target, so the owner check (400), the membership + assignment cascade,
the analytics event, and the HubSpot removal sync are all the same code
path. Declared before `members/:userId` so `me` never reaches the
ParseIntPipe.

**`GET team/stats` is the Phase 2 per-member roll-up (ENG-11074).**
`TeamStatsService` (`services/teamStats.service.ts`) returns
`{ userId, doorsKnocked, callsMade, totalLogged, lastActivityAt }` per
CURRENT member (owner + membership rows, zero-filled) from two
`groupBy(['actorUserId'])` reads over `ContactInteractionDoorKnock` +
`ContactInteractionPhoneBanking` (`actorUserId: { not: null }`, both tables
indexed on `(organizationSlug, actorUserId)`). `lastActivityAt` is max
`occurredAt` — when the work happened, not when it synced. It never calls
Clerk (the invite-paging 502 lesson lives on `listTeam` alone), and carries
no name/email/role (the webapp joins by `userId` against `GET team`).
Work logged by a since-removed member is invisible by design — their rows
keep `actorUserId` but no membership row means no output row (open product
question, tracked on the epic).

**Team accounts are Win-only in Phase 1.** Serve staff accounts are an
explicit non-goal — every elected-office surface stays owner-only via
`UseElectedOfficeGuard`. `createInvite` rejects an `eo-` organization slug
with a 400, since a membership row on an eo- org would half-work
(org-scoped routes would admit the member, but no Serve surface actually
checks for anything but ownership). This is the only enforcement point
because invite is the only route that can create a membership row.

**Invite and revoke are manager+, not owner-only.** "A manager can invite
other managers" is a stated ENG-10816 goal, so neither `createInvite` nor
`revokeInvite` carries `@OwnerOnly()` — any resolved role (owner or
`campaignAdmin`) may invite or revoke a pending invite. Only member
management (`PATCH`/`DELETE team/members/:userId`) is owner-only.

**A volunteer invite's `outreachId` is optional (ENG-11058).** The team
page's Invite drawer sends a general volunteer invite with no `outreachId` —
legal since the ticket dropped the DTO refine that used to require one; the
invite still forbids one on a `campaignAdmin` invite. The outreach drawer's
per-list entry point (ENG-11049, ENG-11056) is a second, still-live way to
invite a volunteer, and _its_ invites still carry an `outreachId`; when
present, `inviteMember` validates it belongs to the inviting org via
`OutreachAssignmentService.assertOutreachInOrg` _before_ anything is written
or a Clerk invitation is sent. When an `outreachId` is present, the invite
and the eventual `OutreachAssignment` are created in the same act: the
direct-add branch creates the membership + assignment in one transaction;
the Clerk-invitation branch carries `outreachId` in `TeamInviteMetadata`
(optional — absent for both `campaignAdmin` and a general volunteer invite)
and `acceptInvite` creates the assignment inside the same transaction as the
membership, threading `tx` into `OutreachAssignmentService.assign`. A
general volunteer invite (no `outreachId`) skips this entirely — the
volunteer lands on `/volunteer`'s empty state until a manager assigns them
work. If a list-scoped outreach was deleted between invite and accept, the
membership still commits and the assignment is skipped (logged, not
thrown) — only a genuine unexpected error rolls the transaction back.
`AcceptInviteResponse.assignment` carries a lightweight pointer (outreach
id/type + channel pointer) when one was created, so the webapp can route the
volunteer straight to their work; null for a `campaignAdmin` accept, a
general volunteer accept, or a skipped assignment. `PendingInvite.outreachId`
exposes the same field on the pending-list response — the team page's own
table renders a general volunteer invite (`outreachId: null`) as a normal
pending invite with Revoke, and a list-scoped one (ENG-11056) with a
"Managed in outreach" label instead. `Team - Member Invited` fires
`listScoped: true` for a volunteer invite that carries an `outreachId`.
`PATCH team/members/:userId` also carries the same two-value role enum, so
the owner can move an existing member between `campaignAdmin` and
`volunteer` — a role change never creates or touches an
`OutreachAssignment`; volunteers get their list only through an invite (or
never, for a general one, until a manager assigns them one).

**An invite's optional `phone` only ever backfills a blank profile
(ENG-11058).** `InviteTeamMemberDto.phone` (validated via contracts'
`PhoneSchema`) rides in `TeamInviteMetadata` for the Clerk-invitation branch
and is written straight through for a direct-add — in both cases the
condition is `!User.phone` on the target account, checked immediately before
the write, so an invite can never clobber a number the person already saved
to their own profile. Accept writes it (alongside the existing name backfill)
inside the same transaction as the membership row.

**Invite branches on whether the email has a local account** (never a
Clerk-only check): a known email gets added directly + emailed
(`EmailService.sendTeamMemberAddedEmail`); an unknown email gets a Clerk
invitation (`ClerkInvitationsService.createTeamInvitation`) carrying
`TeamInviteMetadata` as `publicMetadata` — Clerk copies that onto the user
at sign-up, which is the entire persistence mechanism for a pending invite
(nothing is written to Postgres until accept). Clerk emails that invitation
itself, except to an `isTestUser` address (`notify: false`): those mailboxes
don't exist, and the bounces get the dev Clerk instance's email paused
(ENG-11573). `GET team` merges Postgres membership rows with `listPendingTeamInvitations(slug)`, which pages through
Clerk's _entire instance-wide_ pending-invitation list (it has no
server-side org filter) before filtering to this org — a single page would
silently drop this org's invites once the instance-wide pending count
exceeds the page size. Each page uses `CLERK_LIST_TIMEOUT_MS` (10s), not the
`SessionGuard`-tuned `CLERK_API_TIMEOUT_MS` (2s) — this loop is a heavy,
non-hot-path list op, and a page merely running slow under normal Clerk
latency shouldn't 502 the whole team read. A page that times out or hits a
Clerk 429 gets up to 2 retries (honoring `retryAfter` on a 429) before the
error propagates to `BadGatewayException`.

**Revoke clears the invitee's own metadata too, not just the invitation.**
An invitee who already signed up via the invite link carries the same
`publicMetadata` on their own Clerk user, and accept reads only that (never
the invitation object) — so revoking the invitation alone would leave a
signed-up-but-revoked invitee still able to accept. `revokeInvite` looks up
any Clerk user by the invitation's email and clears their invite metadata
too, best-effort (a failure there must not undo the revoke, which already
succeeded).

**Accept never trusts the request.** It reads `request.user` (never
`effectiveUser` — that resolves to an impersonating admin under
impersonation, the wrong Clerk record) and fetches that user's own Clerk
`publicMetadata` server-side, retrying that read once on a Clerk timeout
(it is idempotent, and a single 2s stall otherwise 502s the lookup). When
that metadata is absent — an invitee who signed up organically instead of
through the ticket never receives Clerk's
copy (ENG-11027) — both accept and `GET team/invites/mine` fall back to the
pending invitation addressed to one of the user's Clerk-**verified** emails
(matches that all point to one org redeem; matches spanning several orgs
resolve to none). A
fallback-accept also revokes the invitation object after the DB commit,
best-effort, so it can't be re-consumed or linger as pending.
`@@unique([organizationSlug, userId])` makes a double-accept a Prisma unique-constraint conflict; that's caught and turned
into a 200 with the _persisted_ row, never the request body — response
source is always the DB, not request input. That read-back is a double-accept
recovery only: when the row it finds is a `resident` one, the invitee joined the
office's civic panel after being invited, so accept throws a 409 and the
invitation stays pending. Because such an invite can never be accepted,
`resolvePendingInvite` (`GET team/invites/mine` and accept alike) resolves it to
no invite whenever the user already holds a `resident` row on the org it names —
reporting it would route them into that 409 on every sign-in, with no way to
decline and no manager-side exit. The invitation itself is left pending for the
admin. The Clerk metadata clear runs
_after_ the DB commit; a failed clear just means the next accept retries it.

**Owner has no membership row**, so `:userId === Organization.ownerId` is a
400 on both member-management routes (ownership transfer is out of scope).

**Removal deletes the member's outreach assignments in the same transaction**
(ENG-11048): assignments are access grants, not attribution — attribution
lives on the interaction rows' `actorUserId` — so a removed member keeps no
lingering access. `OrganizationTeamService.removeMember` resolves
`OutreachAssignmentService` lazily via `ModuleRef` rather than injecting it:
`OutreachModule` imports this module for `@UseOrganization()`, and its own
import graph closes a multi-module cycle a single `forwardRef` can't break
(same reasoning as `RaceOpponentService` in `campaignIdeology.service.ts`).

## The owner line and billing

`@OwnerOnly()` draws the explicit line at member management (role change,
removal). Subscription billing is owner-only by existing scoping rather
than by decorator: subscription checkout/portal are personally scoped
(`findActiveByUserId`, the user's own Stripe `customerId`), so a manager
can't touch the owner's plan — that line is pinned by regression tests
(ENG-10819), not a guard. One-time purchases (create-checkout-session,
complete-free-purchase — texts, polls) are deliberately manager-allowed:
the manager pays on their own card (decision 2026-07-28). Ownership
transfer is out of scope in-product; recovery is a manual admin runbook
(ENG-11026). Detail: `src/payments/AGENTS.md`.

## Volunteer surface map (Phase 1.5)

A volunteer's entire read surface is "assignments where assignee = me"
(`OutreachAssignment` — an ACCESS GRANT, never attribution; attribution is
the interaction rows' `actorUserId`). The `@AllowVolunteer()` allowlist is
fail-closed and opened route by route:

- `DELETE /organizations/team/members/me` — self-removal (ENG-11137), the
  volunteer's one write on the team controller. The webapp's entry point is
  "Leave campaign" in the volunteer sidebar.
- `GET /outreach/assignments/mine` — the whole volunteer read surface
  (`src/outreach/AGENTS.md`, which also covers assignment mechanics:
  idempotent assign, assignee-must-already-be-a-member 422, the org
  invariant, removal cascade).
- The phone-banking caller (`PhoneBankingAccessService`) and the
  door-knocking walk (`utils/doorKnockingAccess.util.ts`) — a volunteer is
  admitted only when `OutreachAssignmentService.existsFor` finds an
  assignment on the target's outreach envelope; an unassigned volunteer
  gets **404, not 403** (don't leak existence — ENG-11050 precedent).
  Never the district voter pack, turf CRUD, or list deletion.
- Contact-notes CRUD — the one CRM carve-out (ENG-11057):
  `ContactNoteVolunteerAccessService` (`src/contactNote/services/`) scopes
  by `existsForPerson` (assigned to any outreach whose list/route reaches
  that person), same 404-not-403 posture.
- `GET /onboarding/contacts/stats` — only because that route is
  `@PublicAccess`; a volunteer sending the org header must not be 403'd on
  an endpoint anonymous callers can reach.

Everything else fails closed. The CRM (`UseEngagementContext`) and voter
file (`CanDownloadVoterFile`) deny volunteers permanently by design — the
PRD's data-protection guarantee is that volunteers log results but never
read or export the underlying voter file — and `UseElectedOffice` stays
owner-only (Serve staff is a named follow-on), all asserted by test.

## Analytics

Server events use the PRD vocabulary (`EVENTS.Team` in
`src/vendors/segment/segment.types.ts`): `Team - Member Invited` (`role`,
`invitedByRole`, `listScoped`), `Team - Invite Accepted`,
`Team - Role Changed` (`fromRole`, `toRole`), `Team - Member Removed`,
`Team - Outreach Assigned` / `Team - Outreach Assignment Removed`.
`Team - Campaign Switched` fires client-side in the webapp. Every event
additionally carries `actorUserId`/`actorRole`, enriched centrally by
`AnalyticsService` from request context (`src/analytics/`) — never add
per-event actor props.

## HubSpot contact sync (ENG-10826, ENG-11030)

Direct-add, accept, role-change, and removal each fire-and-forget a call
into `CrmTeamMembersService` (`src/crm/crmTeamMembers.service.ts`) after
the Postgres write — a HubSpot outage must never fail or slow the
response, so the call is `void`-invoked and its own errors are caught and
logged, never surfaced.

The role lives on the Contact-Company association as a user-defined
**label** (Candidate / Campaign Manager / Volunteer), not on an unlabeled
association — the relationship is many-to-many (one person can manage one
campaign and own another), and a label says which company a role applies
to. Label `associationTypeId`s are portal-specific (Ops creates them per
portal), so they're resolved at runtime by label **name** via
`AssociationLabelsService` (`src/crm/associationLabels.service.ts`, shared
with the campaign-sync path in `crmCampaigns.service.ts`), cached per
process. A label Ops hasn't created yet logs loudly and the labeled write
is skipped — HubSpot silently drops writes to an undefined association
type, so a silent miss would look like a success.

- **Direct-add / accept**: upserts a contact by email and associates it
  with the campaign's company under the role's label.
- **Role change**: passes `fromRole` through so the old label is archived
  (`batchApi.archiveLabels` — never `batchApi.archive`, which detaches the
  contact from every company association) before the new one is written.
- **Removal**: archives the labeled association for that campaign's
  company. The `team_role` contact property is cleared only when the user
  has no remaining `OrganizationMembership` row anywhere — a role on a
  different campaign must not be blanked by this org's removal.

The non-primary label association must never displace a team member's own
`primaryCompanyToContact` association from their own campaign (ENG-10826
regression, still covered).

`team_role` (values, not labels — `owner` / `campaign manager` /
`volunteer`) is still written alongside the label for CS, pending the data
team's Attribute Registry recording one owner between the property and the
label.

## Org listing gotcha

`GET /v1/organizations` is owned-or-member
(`OR: [{ ownerId }, { memberships: { some: { userId } } }]`) and threads the
viewer's own role onto each entry. This response schema (`APIOrganizationSchema`
in `organizations.controller.ts`) previously 500'd the _whole list_ on a
null external-sourced leaf under `@ResponseSchema` — keep new/changed leaves
nullable, and remember `@ResponseSchema` silently no-ops without the
per-controller `@UseInterceptors(ZodResponseInterceptor)`.

The two lookups behind `makeFriendly` and `resolveServeContext` go through
`lookupElectionRow`, where a `NotFoundException` means the org points at a row
that no longer exists, which is a data repair job, not a request or a job to
fail. The other org reads in this service (`resolveCitySlug`,
`getDistrictForOrgSlug`, `getDistrictAndBallotLevelForOrgSlug`,
`getCrmCompanyOrgContextByOrgSlug`, `resolveDistrict`) still take the bare
lookup and still throw on a stale row. Swallowing the miss into "no position or
district resolved" — with a warn carrying the org slug and the stale id — is
what keeps one dangling `overrideDistrictId` from 404ing the whole list, which
the webapp reads as "brand-new user" and answers with onboarding, and which
also hides the `gp-admin` screen that would clear the override. It is also what
keeps a dangling `positionId` from propagating out of `resolveServeContext`,
where it dead-lettered every dispatch job for three orgs and paged the on-call
(ENG-11628, ENG-11629, ENG-11737): every caller of `resolveServeContext` already
handles a null context by skipping that org. `resolveServeContext` returns null
too when an `overrideDistrictId` is set but does not resolve, rather than
falling back to the position's district: an override exists because that
district is the wrong scope for the org, and the fallback would dispatch for a
different place with nothing but the warn to show it. That warn is the
`organization-stale-election-row` alert, not just a log line: a deleted row
never comes back on its own, so the alert is what says the repair is owed.
`BadGatewayException` is a different case: still tolerated on the list only
(`tolerateElectionDbFailure`), still surfaced everywhere else.

`applyPatch` writes `positionId` only when the patch sets
`ballotReadyPositionId`, never from the resolved position, so an unrelated edit
cannot null a link that is merely unresolvable right now.

## Who can set `overrideDistrictId`

`Organization.overrideDistrictId` names a people-db district and, where it is
set, it is the only scope every district-derived metric and contact lookup for
that org reads from (`src/campaigns/AGENTS.md` has the metric-by-metric
breakdown). It is therefore staff-set, never caller-supplied, and no write
path takes the id off a user session's request body:

- `PATCH /v1/organizations/admin/:slug` (`M2MOnly`) takes a raw id via
  `AdminPatchOrganizationDto`.
- `PUT /v1/elected-office/:id/district` (`M2MOnly`) takes a state + L2 district
  name and resolves the id server-side via `resolveOverrideDistrictId`.
- `POST /v1/elected-office` (user session) does **not** accept it. When the
  request carries an `X-Organization-Slug` the new `eo-` org inherits whatever
  the existing org already holds; with no organization context it is created
  null. The self-service `PATCH /v1/organizations/:slug` leaves it out of
  `PatchOrganizationDto` for the same reason.

Adding a write path means resolving the id from something the caller is already
entitled to, not accepting one.

## `positionId` is never the caller's BallotReady id, verbatim

`Organization.positionId` is election-api's own id — every later read (campaign
launch, contacts' district resolution, the CRM) feeds it straight into
`getPositionById`, which 400s on a BallotReady id. A write path that accepts a
`ballotReadyPositionId` must resolve it server-side before it lands on
`positionId`, never store the body's id directly.

`POST /v1/elected-office`'s net-new branch (no `X-Organization-Slug`) does this
via `OrganizationsService.resolveOrgData`, the same resolver `PATCH
/v1/organizations/:slug` uses — a `ballotReadyPositionId` that doesn't resolve
to a position is a 400, matching `applyPatch`.
