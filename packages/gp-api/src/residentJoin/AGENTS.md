# src/residentJoin/

A resident signs themselves up for one elected official's civic panel, and then
answers one onboarding step. Two resources, one module:

| Route                            | Auth          | Writes                                      |
| -------------------------------- | ------------- | ------------------------------------------- |
| `GET /v1/resident-join`          | public        | nothing                                     |
| `POST /v1/resident-join`         | session       | an `OrganizationMembership` (`resident` only) |
| `GET /v1/resident-join/profile`  | session       | nothing                                     |
| `PUT /v1/resident-join/profile`  | session       | the caller's one `ResidentProfile` row, and this office's membership consent |
| `POST /v1/resident-join/match`   | session       | `User.residentPersonId`, on one of the three endings |

- **One gate for all five endpoints.** `resolveJoinableOffice` is the whole
  predicate: an `eo-` org with an `ElectedOffice`, whose `ManagedCivicPanel` the
  official approved and has not `stopped`, whose **owner's**
  `serve-civic-panel-sign-up` reads on, and whose position resolves. `paused`
  stays open — pause holds the text invites, not the panel. The flag is read for
  the office's owner, never the visitor: the rollout follows the office.
- **Plus one gate of its own on the profile and match routes: a `resident` row
  on that office.** `ResidentJoinService.assertResident` is that predicate, and
  `ResidentMatchService` calls it rather than restating it. The owner and every
  team role are refused, and so is anyone with no row. It is a 404, not a 403,
  matching the join: an office that is not open to sign-up must not say whether
  it exists.
- **The match route also requires THIS office's consent.** `assertConsented` is
  `assertResident` plus a non-null `consentAcceptedAt` on the same membership,
  refused with a 400. The UI already forces address and consent before the
  match, but a route reachable directly must not depend on the UI: a resident
  who agreed to office A holds a row on office B too, and the match writes the
  one global `residentPersonId`. The profile read does NOT gate on consent — it
  is what tells the page whether consent is still owed.
- **The lookup is cached per slug for 60s** (`resolveJoinableOfficeCached`), so a
  repeat view of a shared link costs no metered Amplitude call. `POST` and
  `PUT` deliberately read uncached: they authorise a real row and must see a
  panel the moment it closes. `GET profile` uses the cache, because a read
  authorises nothing. The match reads uncached too: it writes `residentPersonId`.
- **`POST` is idempotent and additive.** An owner or an existing member of any
  role gets that role back and no row is touched. Nothing here writes any role
  but `resident`.
- **The address is per user; the consent is per office.** `ResidentProfile` is
  one row per person and holds only the address, because a resident who joins a
  second panel has not moved. `OrganizationMembership.consentVersion` and
  `consentAcceptedAt` hold the agreement, because the consent copy agrees to
  share an address with "the office I joined" and to hear from them — an
  agreement with one office, not with the panel programme. Both columns are
  nullable and null is "this office has no consent yet"; a second office gets
  its own, and re-saving the address never touches another office's stamp. The
  setup page's gate is this office's `consentAcceptedAt`, not "does a profile
  exist". ADR `2026-12-12-resident-address-per-user-consent-per-office.md`.
- **`PUT profile` upserts** the address on `User`, stamped `consentAcceptedAt:
  new Date()` server-side, on the caller's membership for that office. A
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
  the match step. One column for both would let a match overwrite an identity
  the data team owns. It is `@unique`: one Person is one account, and it is on
  `User`, so it is one identity across every office the resident joined. A
  resident who matched once reads `settled` for a second office and is never
  asked again.
- **The match runs inline and shows at most one candidate** (`ResidentMatchService`).
  It sends one row through the contact-import engine (`VoterQueryService.matchContactUploadRows`
  with `buildContactUploadMatchSql`), so the scoring is the import's and is not
  forked. It never writes `contact_upload_match` — that table needs a parent
  `ContactUpload`, and one resident must not mint one. `verified` is a name plus
  one hard identifier that outscores every other candidate;
  `needs_confirmation` is a single candidate worth showing (a name alone, a
  nickname or a prefix); `new` is nobody to show, and mints a uuid v7. Only
  `reject` writes today, and it mints, so the resident never has to answer
  twice.
- **Confirming is off until a second channel can corroborate it.**
  `decision: 'confirm'` is refused with a 400 and `confirmable` is always
  `false`. Every field the gate could check is typed by the resident (their own
  name, the address they entered), there is no phone on this path, and
  `residentPersonId` is write-once and `@unique`: anyone could type a voter's
  name and street and claim that voter's record permanently, locking the real
  person out. The route and the contract stay so the PR that adds a verified
  phone or code is additive. ADR `2026-12-13-confirm-needs-a-second-channel`.
- **The resident path uses the stricter address predicate** (`strictAddress`).
  The import path compares a first street token by prefix (`street_key LIKE
  'oak%'`), which agrees 'Oak St' with 'Oakwood Ave'. The resident path compares
  the whole house number (letter suffix included) and the whole street name
  exactly. `addressParts` returns both key shapes; only the resident path reads
  the strict pair, so existing imports match exactly as they did.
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
  `new`: minting there would stamp a made-up identity on the account, and since
  `residentPersonId` is write-once and global that resident would never be
  matched against any office's voter file again. A candidate the statement
  found but the `findPeople` read-back could not name is the same answer, for
  the same reason: a half-finished read is not "nobody".
- **A tie is not a match.** The import engine requires the top candidate to
  outscore every other, and resident path needs that more: binding the wrong
  half of a Sr/Jr pair to a write-once `@unique` column locks the right one out.
  A tie is shown (so the resident can say "that's not me") but is
  `needs_confirmation`, not `verified`, and is not confirmable.
- **Only candidates worth showing compete.** `offeredCandidates` filters before
  ranking, so a stronger candidate the flow refuses to ask about (a name-only
  namesake when several people share the name) cannot veto the corroborated one
  below it. `streetNameKey` drops one pre-direction, one designator and one
  post-direction, each only in its own position, so `123 North Street` keeps
  'north' and `123 Fox Run Rd` keeps 'foxrun'.
- **A name-only candidate is shown, and so is every candidate, without a
  confirm.** `isWorthShowing` decides what is offered (`reject` mints and always
  works); nothing is confirmable, for the reason above.
- **The match route is metered per account** (`ResidentMatchRateLimitGuard`,
  10 burst then 10/min, keyed by user id rather than IP). Each call is up to two
  warehouse statements, only `reject` records an answer, and the inputs can be
  changed between calls with `PUT profile`, so an unmetered route is unbounded
  warehouse load and a scripted voter-file lookup. Per account, not per IP: the
  abuse needs a sign-up, and a household behind one address must not share a
  budget.
- **The budget reaches the warehouse.** Both reads (the match statement and the
  `findPeople` read-back) get the caller's signal, and the match passes its
  budget as `submitWaitMs` so the statement id comes back inside the budget. The
  signal is deliberately NOT handed to the submit itself: until that response
  arrives there is no statement id to cancel, so aborting it would orphan a
  statement running under `on_wait_timeout: 'CONTINUE'`. The submit finishes and
  the abort is honoured on the next line. Agent reads keep the signal on their
  submit, because they submit with `CANCEL` and the warehouse stops the
  statement itself.
  Until an id exists `cancel()` has nothing to name, so a submit still waiting
  its default 30s would outlive the resident and leave the warehouse working.
  `PeopleDbxStatementClient` floors the wait at the API's own 5s minimum and
  cancels on abort once the id is there.
- **`unavailable` after an answer keeps the resident on the step.** The first
  read treats it as "try again next visit" and forwards them on. A decision that
  comes back `unavailable` wrote nothing, so the step shows its retry alert
  instead of letting the resident believe their answer was saved.
- **Never copy a resident's address or consent into a fixture, a log or an
  error.** Tests (`tests/residentJoin.routes.test.ts`,
  `tests/residentMatch.routes.test.ts`) seed their own rows, and the match logs
  only the caller's own user id and org slug.
- **A resident can hold more than one panel.** The address is shared, the
  consent is not: read that office's membership, never another office's.

The page and its copy live in gp-webapp: `app/join/` is the one public
landing page, and `app/resident/` holds the onboarding (one page with a
`SETUP_STEPS` stepper: address-and-consent, then the match) and the shell. The
product map entry is gp-api's `product-knowledge/productMap.ts`.
