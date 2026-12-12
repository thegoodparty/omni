# src/residentJoin/

A resident signs themselves up for one elected official's civic panel, and then
answers one onboarding step. Two resources, one module:

| Route                            | Auth          | Writes                                      |
| -------------------------------- | ------------- | ------------------------------------------- |
| `GET /v1/resident-join`          | public        | nothing                                     |
| `POST /v1/resident-join`         | session       | an `OrganizationMembership` (`resident` only) |
| `GET /v1/resident-join/profile`  | session       | nothing                                     |
| `PUT /v1/resident-join/profile`  | session       | the caller's one `ResidentProfile` row, and this office's membership consent |

- **One gate for all four endpoints.** `resolveJoinableOffice` is the whole
  predicate: an `eo-` org with an `ElectedOffice`, whose `ManagedCivicPanel` the
  official approved and has not `stopped`, whose **owner's**
  `serve-civic-panel-sign-up` reads on, and whose position resolves. `paused`
  stays open — pause holds the text invites, not the panel. The flag is read for
  the office's owner, never the visitor: the rollout follows the office.
- **Plus one gate of its own on the profile routes: a `resident` row on that
  office.** The owner and every team role are refused, and so is anyone with no
  row. It is a 404, not a 403, matching the join: an office that is not open to
  sign-up must not say whether it exists.
- **The lookup is cached per slug for 60s** (`resolveJoinableOfficeCached`), so a
  repeat view of a shared link costs no metered Amplitude call. `POST` and
  `PUT` deliberately read uncached: they authorise a real row and must see a
  panel the moment it closes. `GET profile` uses the cache, because a read
  authorises nothing.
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
  civics Person this account is as a RESIDENT, meant for a later match against
  the voter file. One column for both would let a match overwrite an identity
  the data team owns. Nothing writes `residentPersonId` yet.
- **Never copy a resident's address or consent into a fixture, a log or an
  error.** Tests (`tests/residentJoin.routes.test.ts`) seed their own rows.
- **A resident can hold more than one panel.** The address is shared, the
  consent is not: read that office's membership, never another office's.

The page and its copy live in gp-webapp (`app/join/` is the one public
landing page; the setup step and the shell are under `app/resident/`); the
product map entry is gp-api's `product-knowledge/productMap.ts`.
