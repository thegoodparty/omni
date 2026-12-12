# src/residentJoin/

A resident signs themselves up for one elected official's civic panel, and then
answers one onboarding step. Two resources, one module:

| Route                            | Auth          | Writes                                      |
| -------------------------------- | ------------- | ------------------------------------------- |
| `GET /v1/resident-join`          | public        | nothing                                     |
| `POST /v1/resident-join`         | session       | an `OrganizationMembership` (`resident` only) |
| `GET /v1/resident-join/profile`  | session       | nothing                                     |
| `PUT /v1/resident-join/profile`  | session       | the caller's one `ResidentProfile` row      |
| `POST /v1/resident-join/match`   | session       | `User.residentPersonId`, on one of the three endings |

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
- **`PUT profile` upserts** on `User`, stamped `consentAcceptedAt: new Date()`
  server-side. A client-supplied timestamp is not evidence of consent, and the
  request schema has no field for one. `addressLine2` and `googlePlaceId` store
  as `null` when empty, so "no unit line" has one representation.
- **The address is stored as components, never a formatted line.** Google Places
  fills them in and `googlePlaceId` records which suggestion; a resident who
  types their address submits the same fields with no place id. `state` is a
  2-letter code, uppercased by the contract.
- **`User.residentPersonId` is not `User.personId`.** The latter is the
  election-api `gp_candidate_id` of the officeholder or candidate the account
  IS, written only by the data team's reverse-ETL. `residentPersonId` is the
  civics Person this account is as a RESIDENT, matched against the voter file by
  the match step. One column for both would let a match overwrite an identity
  the data team owns. It is `@unique`: one Person is one account.
- **The match runs inline and shows at most one candidate** (`ResidentMatchService`).
  It sends one row through the contact-import engine (`VoterQueryService.matchContactUploadRows`
  with `buildContactUploadMatchSql`), so the scoring is the import's and is not
  forked. It never writes `contact_upload_match` — that table needs a parent
  `ContactUpload`, and one resident must not mint one. `verified` is a name plus
  one hard identifier that outscores every other candidate;
  `needs_confirmation` is a single candidate worth showing (a name alone, a
  nickname or a prefix); `new` is nobody to show, and mints a uuid v7. Both
  `confirm` and `reject` write `residentPersonId` and land on the shell —
  rejecting mints, so the resident never has to answer twice.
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
  being set up) is not a 400 here either: it degrades to `new`.
- **Never copy a resident's address or consent into a fixture, a log or an
  error.** Tests (`tests/residentJoin.routes.test.ts`,
  `tests/residentMatch.routes.test.ts`) seed their own rows, and the match logs
  only the caller's own user id and org slug.

The page and its copy live in gp-webapp (`app/join/`, `app/resident/`); the
product map entry is gp-api's `product-knowledge/productMap.ts`.
