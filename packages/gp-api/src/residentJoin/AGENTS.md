# src/residentJoin/

A resident signs themselves up for one elected official's civic panel, and then
answers their onboarding steps. Two resources, one module:

| Route                           | Auth    | Writes                                                                                             |
| ------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /v1/resident-join`         | public  | nothing                                                                                            |
| `POST /v1/resident-join`        | session | a `CivicPanelMembership` on the office's `ManagedCivicPanel`, with consent and source when sent    |
| `GET /v1/resident-join/panels`  | session | nothing (every panel seat the caller holds)                                                        |
| `GET /v1/resident-join/profile` | session | nothing                                                                                            |
| `PUT /v1/resident-join/profile` | session | the caller's one `ResidentProfile` row, and this panel's seat consent                              |
| `POST /v1/resident-join/phone`  | session | `User.phone` and `User.phoneVerifiedAt`, from Clerk's verified primary                             |
| `POST /v1/resident-join/match`  | session | `User.residentPersonId`: the matched voter on a confirm, a minted id on a reject or nobody to show |

- **A resident belongs to the panel, not the organization.** Their seat is a
  `CivicPanelMembership` (`@@id([civicPanelId, userId])`) on
  `ManagedCivicPanel`, keyed on the panel id, never an `OrganizationMembership`
  with a `resident` role (ADR
  `2026-12-15-resident-membership-lives-on-the-civic-panel.md`). `ManagedCivicPanel`
  keeps `organizationSlug @unique`; a panel spanning several organizations is a
  later change and this key already supports it.

- **One gate for all four endpoints.** `resolveJoinableOffice` is the whole
  predicate: an `eo-` org with an `ElectedOffice`, whose `ManagedCivicPanel` the
  official approved and has not `stopped`, whose **owner's**
  `serve-civic-panel-sign-up` reads on, and whose position resolves. `paused`
  stays open — pause holds the text invites, not the panel. The flag is read for
  the office's owner, never the visitor: the rollout follows the office.
- **Plus one gate of its own on the profile and match routes: a
  `CivicPanelMembership` on that office's panel.** The owner and every team role
  are refused, and so is anyone with no seat. It is a 404, not a 403, matching
  the join: an office that is not open to sign-up must not say whether it exists.
  `assertResident` is public so `ResidentMatchService` gates on exactly the same
  predicate rather than restating it.
- **The match route also requires THIS office's consent.** `assertConsented` is
  `assertResident` plus a non-null `consentAcceptedAt` on the same panel seat,
  refused with a 400. The UI already forces address and consent before the
  match, but a route reachable directly must not depend on the UI: a resident who
  agreed to office A holds a seat on office B too, and the column the answer
  belongs in is the one global `residentPersonId`. The profile read does NOT gate
  on consent — it is what tells the page whether consent is still owed.
- **The match seeds the resident onto the panel's contact status.**
  `ResidentJoinService.seedPanelMember` writes
  `contactStatusService.changeStatus({ field: 'civic_panel', toValue: 'member',
source: 'resident_signup' })` for the minted person id, called from
  `ResidentMatchService` in the same request that records the id — and from its
  `settled` early return too, which backfills a resident whose id predates this
  seed. The record's "On your civic panel" switch, the `civicPanelMember` filter
  and the panel readers all read that layered status, and nothing else on the
  sign-up path wrote it, so a resident read as `left`. It is called here rather
  than by a follow-up request because the status is keyed by person id — the
  first moment it exists is the mint — and a call the client can drop would
  leave them off the panel for good. It seeds ONCE only: a resident who has
  since left (a STOP, a canvass answer, the official removing them) has a
  `left` row by then and is never put back on the panel.
- **The lookup is cached per slug for 60s** (`resolveJoinableOfficeCached`), so a
  repeat view of a shared link costs no metered Amplitude call. `POST` and
  `PUT` deliberately read uncached: they authorise a real row and must see a
  panel the moment it closes. `GET profile` uses the cache, because a read
  authorises nothing.
- **`POST` is idempotent and additive.** An owner or an existing organization
  member of any role gets that role back and no panel seat is written; only a
  caller with neither gets a seat, and the response reports `role: 'resident'`.
  Nothing here writes an `OrganizationMembership` row at all. The response role
  literal is the enum's transitional `resident` value, which the contract
  migration drops.
- **The phone is verified by Clerk, then read by the server.** The resident
  verifies a phone number in Clerk on their already-signed-in account, and
  `POST /v1/resident-join/phone` reads Clerk's verified PRIMARY number and
  writes `User.phone` + `User.phoneVerifiedAt`. The request carries no phone
  field at all: a number typed into a form is not evidence, and the `confirm`
  gate must never accept one. Only a primary whose Clerk verification status
  is `verified` is accepted; anything else is a 400, and a number that was
  merely typed at sign-up stays with a null stamp. The phone is a fact about
  the person (one per account, not per office), so it sits on `User` and every
  office reads the same one — and `GET profile` returns it, or null when none
  is verified. The match sends it as the row's `cell` so the statement compares
  it against the file's numbers; confirming a match against it is the gate
  below.
- **The address is per user; the consent is per panel.** `ResidentProfile` is
  one row per person and holds only the address, because a resident who joins a
  second panel has not moved. `CivicPanelMembership.consentVersion` and
  `consentAcceptedAt` hold the agreement, because the consent copy agrees to
  share an address with "the office I joined" and to hear from them — an
  agreement with one office, not with the panel programme. Both columns are
  nullable and null is "this panel has no consent yet"; a second office gets
  its own, and re-saving the address never touches another panel's stamp. The
  setup page's gate is an address AND this office's `consentAcceptedAt`.
- **Consent is usually given on the join form** (ADR
  `2026-12-23-resident-consent-on-the-join-form.md`). `POST` takes an optional
  `consentVersion` and stamps it, with a server-side time, on the new seat, or
  on an existing seat that has none; a seat that already holds consent keeps
  it. A Google sign-up sends none, so the phone step asks and posts `POST`
  again with the version once the number is verified; the address step asks
  only if consent is still missing. `GET profile` returns this office's `consentAcceptedAt`
  at the top level too, so the page knows consent is given before any address
  is saved.
- **A join from a shared link is recorded on the seat.** `POST` takes an
  optional `source: 'share'` (the thank-you screen's link is
  `/join/<slug>?src=share`) and writes it to `CivicPanelMembership.joinSource`
  on a NEW seat only; null is the official's own link. ADR
  `2026-12-25-resident-share-source-on-the-seat.md`.
- **`PUT profile` refuses a P.O. box and an address outside the office.**
  The contract rejects a P.O. box line (`isPoBoxLine`). The service answers
  400 with `RESIDENT_ADDRESS_OUTSIDE_AREA` and saves nothing when the
  address's state differs from the office's (the org's `overrideDistrictId`
  district, else its position), or when nobody in the office's district
  lives in the address's ZIP (`VoterQueryService.hasZipInDistrict`, one
  warehouse read with a 10s budget). A state it cannot read, a state that is
  not a 2-letter code, a district it cannot resolve, or a ZIP read that fails
  or runs out of time is "cannot tell" and the address saves: a system error
  never holds a resident. The consent refusal runs before that read, and the
  route shares the match route's per-account rate limit, so a loop of saves
  cannot run unbounded warehouse reads. ADR
  `2026-12-25-resident-address-outside-the-office-by-zip.md`.
- **Finishing setup sends one thank-you email per seat.** When `PUT profile`
  saves an address on a seat with consent, for a caller with a verified phone,
  it queues the `residentWelcomeEmail` job (keyed by seat).
  `sendWelcomeEmail` sends it in the official's name and stamps
  `CivicPanelMembership.welcomeEmailSentAt`; a stamped seat sends nothing. The
  stamp lands after the send, so a crash between them can send one more copy.
  A failed send retries and dead-letters, and a failure to queue it is logged;
  neither fails the address save.
  The email names no town or number, so a failed district read never holds
  it.
  Copy: `util/residentWelcomeEmail.util.ts`. ADR
  `2026-12-25-resident-thank-you-email-from-a-job.md`.
- **`PUT profile` upserts** the address on `User`. With a `consentVersion` it
  stamps `consentAcceptedAt: new Date()` server-side on the caller's panel seat
  for that office; without one it keeps the seat's consent and refuses (400) a
  seat that has none, so no address is saved that nobody agreed to share. A
  client-supplied timestamp is not evidence of consent, and the request schema
  has no field for one. `addressLine2` and `googlePlaceId` store as `null` when
  empty, so "no unit line" has one representation.
- **The address is stored as components, never a formatted line.** Google Places
  fills them in and `googlePlaceId` records which suggestion; a resident who
  types their address submits the same fields with no place id. `state` is a
  2-letter code, uppercased by the contract.
- **`User.residentPersonId` is not `User.personId`.** The latter is the
  election-api `gp_candidate_id` of the officeholder or candidate the account
  IS, written only by the data team's reverse-ETL. `residentPersonId` is the
  civics Person this account is as a RESIDENT, matched against the voter file by
  the match step. One column for both would let a match overwrite an identity the
  data team owns. It is `@unique`: one Person is one account, and it is on
  `User`, so it is one identity across every office the resident joined. Once an
  id is recorded, a later visit reads `settled` for every office and is never
  asked again.
- **The match writes `residentPersonId` on an answer, or when there is nobody
  to show.** A reject ("that's not me"), and an empty or unshowable candidate
  set, both mint a uuid v7 the same way: an explicit reject is an answer, and
  nobody to show is a resident who gave their name and address and has no one
  in the file worth offering — leaving the column null would leave them with no
  person at all, so the office cannot record or reach them. A confirm writes the
  matched candidate's real person id instead. All three go write-once
  (`updateMany where residentPersonId: null`, re-read the winner, unique
  violation answers `unavailable`), through the one `record` helper. Do not
  re-add a mint on mount.
- **The match runs inline and shows at most one candidate** (`ResidentMatchService`).
  It sends one row through the contact-import engine
  (`VoterQueryService.matchContactUploadRows` with `buildContactUploadMatchSql`),
  so the scoring is the import's and is not forked. It never writes
  `contact_upload_match` — that table needs a parent `ContactUpload`, and one
  resident must not mint one. `verified` is a name plus one hard identifier that
  outscores every other candidate; `needs_confirmation` is a single candidate
  worth showing (a name alone, a nickname or a prefix); `new` is nobody to show
  or the candidate the resident rejected (both write the mint); `unavailable`
  is a read we could not finish (writes nothing, retryable).
- **Confirming binds on the verified phone.** `confirmable` is true only when
  the top candidate is the unique winner, its first name is not a typo, and
  `phoneAgrees` — the checked comparison of the number the resident verified in
  Clerk against the file's number for that candidate. `matchRowOf` sends the
  verified phone normalized into the L2 shape (`normalizePhone`, `(xxx)
xxx-xxxx`) because the statement compares `VoterTelephones_CellPhoneFormatted`
  directly; an E.164 value would never agree. A number without a verification
  stamp sends `null` as before, so a typed number proves nothing. The address is
  typed by the resident and is NOT a second channel: a candidate that agrees on
  address but not phone is not confirmable, and a tie (`decidesIt` false) stays
  unconfirmable whatever agrees. `decision: 'confirm'` re-runs the match from
  the caller's own stored name, address and verified phone — the request
  carries no person id and no phone — and binds that candidate's person id
  through `record(...)` as `settled`, answering `unavailable` when the read is.
  A confirm whose gate does not hold is a 400. ADR
  `2026-12-18-resident-confirm-on-a-verified-phone`.
- **The resident path uses the stricter address predicate** (`strictAddress`).
  The import path compares a first street token by prefix (`street_key LIKE
'oak%'`), which agrees 'Oak St' with 'Oakwood Ave'. The resident path compares
  the whole house number (letter suffix included) and the whole street name
  exactly. `addressParts` returns both key shapes; only the resident path reads
  the strict pair, so existing imports match exactly as they did — `streetKey` is
  still built from the UNCUT address tokens, `#` included, because an import
  compares it by prefix and its reach must not change.
- **The name gate is the import's, kept.** Last name equal and first name
  near-exact, then phone or address. Address and phone agreeing under a
  different surname is a co-resident, not the same person, so there is no
  any-two-of-three rule.
- **Matching never blocks onboarding.** The read has a budget
  (`RESIDENT_MATCH_TIMEOUT_MS`, 15s) under the statement's 60s ceiling; an
  unreachable warehouse, a timeout, or a failed read is `outcome:
'unavailable'` with nothing written, and the resident continues to the shell
  with the step retryable. A `resolveEligibleDistrict` failure (an office still
  being set up, or a transient org/dataset read) is `unavailable` too, never
  `new`: it is a read we could not finish, so the resident continues and the step
  stays retryable. A candidate the statement found but the `findPeople` read-back
  could not name is the same answer, for the same reason: a half-finished read is
  not "nobody".
- **A tie is not a match.** The import engine requires the top candidate to
  outscore every other, and the resident path needs that more: binding the wrong
  half of a Sr/Jr pair to a write-once `@unique` column locks the right one out.
  A tie is shown (so the resident can say "that's not me") but is
  `needs_confirmation`, not `verified`, and is not confirmable.
- **Only candidates worth showing compete.** `offeredCandidates` filters before
  ranking, so a stronger candidate the flow refuses to ask about (a name-only
  namesake when several people share the name) cannot veto the corroborated one
  below it. `streetNameKey` drops one pre-direction, one designator and one
  post-direction, each only in its own position, so `123 North Street` keeps
  'north' and `123 Fox Run Rd` keeps 'foxrun'.
- **The match returns a name and an outcome, nothing else from the voter file.**
  The candidate is a name only: the voter's first name when
  `firstNameMatch === 'exact'`; on a prefix (`Mic` for Michael) or a typo, the
  response echoes the first name the CALLER typed instead. The last name needs
  no such rule: last-name equality is the engine's gate, so the caller supplied
  it. `age`, `addressLine` and the `match` fact flags are all withheld
  (`null`): `addressLine` would be the voter file's own line, and the fact flags
  would say which of the typed fields agreed. The candidate carries no internal
  person id, and the caller's OWN id still comes back as `residentPersonId`.
  What remains is `outcome`, which is an existence signal accepted as a residual
  risk (ADR `2026-12-18-resident-confirm-on-a-verified-phone`), bounded by the
  per-account rate limit and the withheld fields. The verified phone makes the
  confirm corroborated, but the card still shows no more: `age`, `addressLine`
  and `match` stay withheld.
- **The match route is rate limited per account** (`ResidentMatchRateLimitGuard`,
  an in-memory token bucket keyed on user id). Each call runs up to two
  warehouse statements and a resident who never answers can re-run it, so the
  guard bounds the statement budget and how many times the existence answer can
  be asked. This reverses an earlier removal that assumed the warehouse reaped
  abandoned statements; the guard is a stopgap until an edge rate limit exists.
- **A name-only candidate is shown without a confirm.** `isWorthShowing` decides
  what is offered (`reject` always works and mints); a candidate with nothing
  agreeing is shown so the resident can recognise the name, and only "that's not
  me" is offered.
- **The budget reaches the warehouse.** Both reads (the match statement and the
  `findPeople` read-back) receive the caller's signal, and the match's own
  budget races the read and aborts it when the resident's 15s runs out. How long
  the submit waits is the statement client's business, not this module's: do not
  re-add a parameter here for it.
- **`unavailable` after an answer keeps the resident on the step.** The first
  read treats it as "try again next visit" and forwards them on. A decision that
  comes back `unavailable` wrote nothing, so the step shows its retry alert
  instead of letting the resident believe their answer was saved.
- **Never copy a resident's address or consent into a fixture, a log or an
  error.** Tests (`tests/residentJoin.routes.test.ts`,
  `tests/residentMatch.routes.test.ts`) seed their own rows, and the match logs
  only the caller's own user id and org slug.
- **A resident can hold more than one panel.** The address is shared, the
  consent is not: read that panel's seat, never another panel's.
- **`GET /v1/resident-join/panels` is the resident-only signal.** A resident
  holds no organization membership, so a resident-only account is a zero-org
  account; a brand-new signup is also zero-org. This endpoint is what tells them
  apart for the webapp's post-auth redirect, invite probe and phone-step
  exemption (`residentOnlyOfficeSlug`).

The page and its copy live in gp-webapp (`app/join/` is the one public
landing page, which is the sign-up form itself; its email code is step 1 of a
four-step bar, and the onboarding page holds steps 2 to 4 — the phone, then
the address, then the match — followed by a thank-you screen with confetti
and "Share with a neighbor"; the shell is under `app/resident/`); the product
map entry is gp-api's `product-knowledge/productMap.ts`.

The office response carries `place`, the town the office serves (from its
district's L2 name, as the email used to read it), for copy like "Will you
help me make Maplewood better?". A district read that fails is `null`, never
a closed office.

The match step shows any candidate the read offers, with "Yes, that’s me" and
"That’s not me". A "yes" on a candidate that is not `confirmable` writes
nothing (`matchAnswer: 'unconfirmed'`): the resident's word alone is not
evidence, and the write-once id could not be corrected if it were wrong. Nobody
to show, or a read that did not finish, moves straight to the thank-you
screen. The steps fire
`Civic Panel - Sign-up Step Viewed` / `Step Completed` (`step`, `officeSlug`,
`matchAnswer` on the match) and `Civic Panel - Sign-up Link Shared`.

The join form asks for name, email and consent, then emails a code on a screen
of its own. A "How it works" link under the title opens a drawer (a dialog
from 1024px) saying what joining needs and what happens after; its copy names
no official, so it reads true for every office. Residents never see a password: the sign-up sends Clerk a long
random one, because the instance requires one for candidates. There is no
resident sign-in: residents hear from the office by text and leave by
replying STOP, so nobody needs to come back.

Every resident page renders inside `ResidentFrame` (`app/join/ResidentFrame.tsx`):
the official's photo (with a GoodParty heart), name and office in a gradient
band (full on the first screen, slim on the steps, none on the thank-you
screen), and a bottom bar with the step's actions and "Powered by
GoodParty.org". `officialAvatarUrl` on the office
and panel responses is the owner's `User.avatar`, or null for initials.
`/join/*` and `/resident/*` load no third-party scripts (ADR
`2026-12-22-resident-pages-load-no-marketing-trackers.md`).
