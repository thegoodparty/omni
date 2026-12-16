# peopleDb

gp-api's voter engine: the filter pipeline, id `in`/`notIn`, trigram search,
stats/aggregates, CSV download and door-knocking targeting.
`ContactsService` (`src/contacts/`) and `src/doorKnocking/` call it directly.

Voter reads are served from **Databricks** — the `mart_gp_api` schema, reached
over the Statement Execution API (`databricks/`). No Prisma, no connection
pool. The services under `services/` are the module's public surface; each one
delegates to a `databricks/` service and logs the read.

The column contract is hand-maintained. `voter.types.ts` declares the `Voter`
row shape the SQL builders and column shapes in `voter.select.ts` are written
against — nothing generates it, so a column added to the mart has to be added
there before anything here can read it.

## Which table a read uses is decided once per request

There are two people tables in `mart_gp_api`, same columns, same ids:
`gp_api_voters` (the L2 voter file) and `gp_api_constituents` (a superset that
adds consumer-only people, today Michigan only). `PeopleDataset.base` names
the choice (`'voters' | 'constituents'`) and `peopleTable(dataset)` in
`databricksVoterSql.util.ts` maps it to the table.

`services/peopleDataset.service.ts` decides it per organization: a Serve
(`eo-`) org whose owner has the `serve-consumer-data` flag reads
`constituents`; every other org, and every Win org without exception, reads
`voters`. It is an Amplitude call (two for Serve, one for Win, which asks
only about imported contacts), so the caller resolves it once per request,
job or chat turn and passes it down. `ContactsService` does that in
`withOrgDistrictResolution`, beside the district, and hands it to modules
that call this one directly through `resolveEligibleDistrict`.

Every public service here takes the dataset as a required argument, so a new
caller cannot compile without choosing. `DatabricksVoterService`'s
`resolveDistrict(districtId, dataset)` returns the district with its `table`,
and every SQL builder reads `district.table`; there is no module-level voter
table to fall back on. The district cache holds only the district's identity and the
table is attached per call, so one org's choice never leaks to another org in
the same district. The census marts (`gp_api_district_census_stats`,
`gp_api_district_census_demographics`, `gp_api_block_group_census_demographics`)
are the same for both.

## Imported contacts join the read

Any org, Serve or Win, whose owner has `serve-import-contacts` and that has
at least one `contact_upload_match` row with a `personId` gets
`overlayOrgSlug` and `overlayDistrictId` (its own district, from its override
district or position, as `ContactsService` resolves it) on the dataset. An org
that has imported nobody reads the plain table, exactly as with the flag off.
The check is a live, indexed Postgres read, so an upload shows on the next
read. It exists because Databricks caches no federated query: with the join on
every flagged org, dev's result cache hit rate fell from about 90% to about
15% and `wh-gp-api` queued reads for up to a minute while the release train's
E2E ran (ENG-11574). A Win campaign keeps `voters` as the base, so its imported
people read NULL, so unknown, in party, voter status, turnout and the other
voter-only columns, and `Registered_Voter` reads NULL for them
(`registeredVoterSql`). `resolveDistrict` then sets `district.table` to
`contactOverlayTable(...)`: the district-filtered people table FULL OUTER JOIN
the org's imported contacts and its residents, read **directly** from gp-api's
Postgres through Lakehouse Federation (`<PEOPLE_DBX_FEDERATION_CATALOG>.public`),
not from a dbt view — one repo owns the read
(`docs/adr/2026-10-29-people-reads-join-the-contact-overlay-at-read-time.md`).
The upload branch is the fold the old dbt view ran: `contact_upload_match`
JOIN `contact_upload` on `upload_id` and `organization_slug`, one row per
`(organization_slug, person_id)` with `bool_and(is_new_person)` and
`max_by(col, struct(created_at, row_index)) FILTER (WHERE col IS NOT NULL)`
per column. The org predicate is inlined into every federated branch, on each
table that carries `organization_slug`.

- Uploaded cell, landline, address line, city and ZIP win over L2; names,
  district columns, location and demographics stay L2. A resident's own
  sign-up wins over both, per column (`resident > upload > L2`) for name,
  email, phone, address line, city and ZIP; a resident has no landline.
- The join adds `Email`, `ContactIsNew` and `ContactSource`. Reads without the
  overlay project `NULL`, `false` and `'l2'` (`projectColumn`), so
  `Person.email`, `Person.isNewContact` and `Person.source` are always present.
  The CSV export appends `Email` and `New Contact` only with the overlay. Search
  with an `@` matches `lower(Email)` when the overlay is on.
- `ContactSource` (`'l2' | 'imported' | 'residentSignup'`) is provenance, and
  it is a separate column from `ContactIsNew` on purpose. A resident who signs
  themselves up for an office's civic panel is usually an L2 voter, so
  `ContactIsNew` stays false for them: it drives the "not in your voter file"
  labels, a NULL `Registered_Voter` and Win's new-contact counts, all of which
  would be wrong about a voter. See "Residents join the read" below.
- New people (`is_new`, gp-api-minted uuid ids) get the district's State and
  district column written in, and appear only when the read's district is
  the org's own. Any other district filters them out and keeps L2's scope
  columns, so an imported person with no L2 row there drops out of scope.
- The `hasEmail` filter is `Email IS NOT NULL` with the overlay and `FALSE`
  without it (no column to test, and no one there has an email). The list
  detail's `email` count compiles to the same predicate. Email outreach forces
  it on every count and resolve (`src/emailOutreach/`).
- Where vendors are mocked (never prod), a test organization can have a
  stand-in email audience instead: `services/peopleEmailFixture.service.ts`
  reads it from a `people_db` vendor mock record, and the list detail's
  `email` count and email outreach's count and resolve use it in place of the
  warehouse for that organization. It exists because a preview's database
  never feeds the overlay, so the email E2E has no other way to reach anyone.
  It holds SES simulator addresses only, checked again on read. The list
  builder's live count (`POST /v1/contacts/count`) still reads the warehouse,
  so a builder-made list shows 0 there for such an organization.
- Org slug, state and district name are inlined as escaped literals
  (`stringLiteral`), because a table expression cannot carry bound
  parameters. One join, never a UNION (a union over the mart's columns
  doubled compile time).
- A person read (`buildPersonSql`) rebuilds the join with its bound id
  inside both sides, so the warehouse joins one person instead of the
  district. Reads without the overlay are unchanged.
- `Person.registeredVoter` reads `Registered_Voter`, a column only
  `gp_api_constituents` has (false for consumer-only people). Voter reads
  project `true`, and a new person reads NULL (`registeredVoterSql`).
- A new person's party is unknown, not Other: `Person.politicalParty` is
  null for `ContactIsNew` rows (`transformToPersonOutput`), and with the
  overlay the Other party filter adds `AND NOT ContactIsNew`
  (`buildPartyValuePredicate`). A voter-file person with no party is still
  Other, and the pack never holds a new person (no rooftop point).
- A Win campaign is told how many of its people are new
  (`docs/adr/2026-10-30-win-new-contacts-counted-next-to-voters.md`).
  `countNewContacts` on `buildDistrictStatsSql`,
  `buildListDetailAggregatesSql` and `buildCountSql` (ungrouped only; set
  by `ContactsService` for a non-`eo-` org with the overlay, through
  `ListPeopleDTO.countNewContacts` for a count) leaves every count as it was and adds, of each, the
  people with `ContactIsNew` as trailing `new_*` columns of the same
  statement (`newContactsCount` on `ComputedDistrictStats`, `newContacts`
  on `PeopleListDetailAggregatesResponse`). Without the overlay the option
  is a no-op, so the statement is unchanged.
- The `source` filter (`PeopleFilters.source`, a plain array, the one key
  `transformFilters` reads without an operator): `voterFile` is
  `NOT coalesce(ContactIsNew, false)`, `imported` is
  `coalesce(ContactIsNew, false)`, `residentSignup` is
  `ContactSource = 'residentSignup'`. The first two are the exhaustive split
  `ContactIsNew` draws, so picking both emits nothing; `residentSignup` is
  orthogonal to them (a resident matched to an L2 row is both) and ORs in.
  Without the overlay `imported` and `residentSignup` alone are `FALSE`
  (nobody, not an error) and `voterFile` alone emits nothing.
- Turning the flag off returns the org to the plain table at once. That is
  the kill switch for a federation outage, since every read for a flagged org
  depends on it.

## Residents join the read, through the same seam and behind the same kind of gate

A Serve office whose residents signed themselves up for its civic panel gets
its residents in the same overlay join, not a second table. The join walks
`civic_panel_membership` -> `managed_civic_panel.organization_slug` ->
`user_resident_identity` -> `resident_profile`, keyed on
`user.resident_person_id`: the civics Person the resident's own match wrote. A
resident holds no organization membership (`src/residentJoin/AGENTS.md`), so
the office comes from the panel. `user_resident_identity` is a Postgres view
the migration `20261216070000_user_resident_identity_view` creates: the
federation connector cannot load a table whose federation grant is column-level
only (it fails `LOAD_TABLE` before column pruning, verified against dev), so
the safe `user` columns are exposed through a view with a table-level grant
and `user` keeps its column-level grant. The resident's address appends
`address_line2` only when it is non-empty.

It is gated exactly like imports, and for the reason ENG-11574 taught: a live
`hasResidentLayer` existence check, so an office with no matched residents
never joins the resident tables, and reads the plain table as if the layer did
not exist. The check is a `CivicPanelMembership` on the office's
`ManagedCivicPanel` whose user has a `residentPersonId` — a seat without one
cannot appear, and opening the join for a panel of them would buy the
ENG-11574 regression for nobody. A second, env-level switch
(`PEOPLE_DBX_RESIDENT_LAYER`) holds the whole layer back until that migration
has run in the environment: naming the view before it exists fails every joined
read. It is on in dev only; preview stays off because a preview's database is
unreachable by Databricks, and prod stays off until dev confirms the layer.

**The join has two flags, not one, and that is load-bearing.** The resident
layer and the import overlay are gated by _different_ feature flags — a Serve
office can have residents and `serve-import-contacts` off — so
`PeopleDataset` carries `overlayUploads` and `residentLayer` separately, and
`contactOverlayTable` varies what the overlay side may reach on both:

- Without `overlayUploads` the upload branch is not referenced at all, so an
  upload row cannot join and no upload column is reachable — only residents.
- Without `residentLayer` the resident branch is not referenced at all, so a
  read never names the resident tables before the migration has run.
- Upload-first projections then read L2 only (`b.\`…\``, no `coalesce`with`o.`— a fallback would still hand the office an upload's number for a person
L2 left blank),`Email`projects NULL,`ContactIsNew`projects false, and`ContactSource`never says`imported`.
- The upload marker (`OnUploadedList`) is `o.id IS NOT NULL AND NOT
o.is_resident` with both layers, never on mere presence of an overlay row: a
  resident row carries an id too, and `readUploadedContactCounts` would
  otherwise count residents as uploaded contacts.

Anything that asks "does this read see imports" keys on `overlayUploads`;
anything that asks "does it see residents" keys on `residentLayer`. The
overlay's _presence_ only means the join happens at all.

Two properties are load-bearing:

- **`ContactIsNew` is not set for a resident.** It drives "not in your voter
  file" labels, a NULL `Registered_Voter` and Win's new-contact counts, and a
  resident who is also an L2 voter would be mislabelled by all three. The new
  column carries the provenance instead.
- **One row per id across the layers.** A person the office both imported and
  holds as a resident is common (residents are usually L2 voters), so the
  overlay side merges the upload fold and the resident branch on `id` by FULL
  OUTER JOIN, and `is_new` is false whenever the row is a resident. A second
  row for the same id would double every count and show the person twice.
- **The resident field source is the address, and it is the resident's own.**
  `ContactSourcesResponse.fields.address` reads `{ kind: 'resident_signup' }`
  only when the read can honour it — `hasResidentLayer` true _and_ this org
  holding this resident — because a claim the read cannot honour would label a
  value we never read. The join now puts the resident's own address over
  L2's, so the claim is accurate. The kind carries no office slug on purpose
  (`ContactFieldSourceSchema`), because the membership row already carries the
  office and a field-level one would leak one office's affiliation onto a
  person another office can read.
- **`GET /v1/contacts/stats` reports `residentSignupCount`** when the read
  joins residents. Zero is a real answer, and it is what the list builder reads
  to decide whether the Source filter's `residentSignup` value could match
  anyone — the server's own answer, rather than a second flag check in the
  button.

The agent mart views `serve_agent_contact_overlay` / `win_agent_contact_overlay`
in gp-data-platform still read the dbt `gp_api_contact_overlay` view and are
not part of this read; until gp-data-platform updates them the agents do not
see residents, and if that dbt view is later dropped they must move or it
stays.

A priority's read models its coded answers against the district
(`districtCensusSql.util.ts`, read through `StatsService`):
`buildDistrictCellsSql` (op `district-cells`) counts the district's people
per age band, gender, tract (the first 11 digits of
`Census_Block_Group_Geoid`) and race (L2's `EthnicGroups_EthnicGroup1Desc`
folded into the census categories), beside the district's ACS row and its
adults per tract (`buildDistrictTractAdultsSql`; a failed tract read gives an
empty map and the frame keeps the voter file's tracts), and
`buildAnswerCellsSql` (op `answer-cells`) sums the given people's answers in
the same cells. Each person's yes share rides in on an inlined id list
shared with others of the same value, so only sums come back.
`buildThemeCellsSql` (op `theme-cells`) counts each of a priority's themes'
people in the same cells, one column per theme, for the results page's
signal label (Strong, Some or Low signal).
`buildRespondentCellsSql` counts people the same way plus L2 tenure,
`buildDistrictTractAdultsSql` sums adults per tract,
`buildPoolCellsSql` counts everyone a filter matches in the district's
cells (who a channel or a door area can reach, for sizing a priority's
first round, read through `VoterQueryService.getPoolCells`), and
`buildTractGridCellsSql` returns the grid squares a set of tracts' people
live in, from which gp-api draws the area a priority has not reached. All
return counts or square indexes, never a person. The civic panel reads the
respondent cells for its members to steer its invites (see the contacts
AGENTS.md, "Steering by census"); its door draws keep to one tract through
the walkable-area read's `tract` (`tractSql`). The grid stands in
for tract outlines until the warehouse publishes them
(https://app.clickup.com/t/17tnw2b6k0u); `DistrictCensusComposition.shapeOfTracts`
is the one place to swap. `buildTractPlacesSql` (op `tract-places`, read
through `StatsService.findTractPlaces`) is what a tract's human name is
worked out from: per tract, the mean of its residents' points rounded to
three decimals, and the street most of them live on, by `COUNT(*)` over
the parsed `Residence_Addresses_StreetName` and
`Residence_Addresses_Designator`. Aggregates only; the civic panel stores
the name (see the contacts AGENTS.md, "Tract names").

## Early and absentee voters are a separate table, not a column

The `votedInElection` filter ("Voted in election") reads
`gp_api_voter_eav_general_2026`: the ids L2 reports as having already
voted early or absentee in the 2026 General, rebuilt twice daily from a
manual upload (gp-data-platform#1266). Its sibling key
`votedInElectionReportedIds` carries the people the campaign recorded as
already voted, and the one clause ORs them in for Yes,
`(id IN (SELECT id ...) OR id IN (...))`, and excludes both for No as a
`NOT EXISTS`. Both subqueries carry a `MERGE` join hint: left alone Spark
broadcast the table and ran an executor out of memory (ENG-11522), and a
`NOT IN` is a null-aware anti join that can only broadcast, hence
`NOT EXISTS`. Alone, the
sibling key emits nothing. It works the same on both people tables; a
consumer-only constituent is never in the L2 table. It is apart from
`gp_api_voters` because that table rebuilds monthly
(`docs/adr/2026-10-26-voted-in-election-includes-l2-early-absentee.md`).
Not every state reports, so No does not mean the voter has yet to vote.
`buildPersonSql` reads the same table as a trailing
`early_absentee_voted` column, so a person's detail can show "Already
voted" without a second warehouse round trip; `findPerson` sets
`voted: true` from it and ContactsService ORs in the campaign's answer.

Consumer-only rows are NULL in every voter-only column (party,
`Voter_Status`, `StateVoterID`, vote history, `Voter_Independent_Affinity`,
`hf_ideology_general`, every `hs_*` score) and most have no `LALVOTERID`,
which is why `Person.lalVoterId` is nullable.

## Every voter read emits one log line

`databricks/voterReadLog.service.ts` wraps each read: it times the Databricks
call, collects the statement ids it issued, and emits one flat
`people-db voter read` line at a stable message so a LogQL query can aggregate
a window of them. Flat rather than nested because LogQL cannot unwrap nested
json without a parser expression per field.

| field            |                                                     |
| ---------------- | --------------------------------------------------- |
| `op`             | which read (table below)                            |
| `districtId`     | the district the read was scoped to                 |
| `dataset`        | `voters` or `constituents`, the table it read       |
| `contactOverlay` | whether the read joined the org's imported contacts |
| `dbxMs`          | wall-clock ms for the whole operation               |
| `statementIds`   | every Databricks statement id the operation issued  |

`statementIds` is an array, not a scalar, and is collected **per operation**:
`list` issues a count and a page, `stats` issues a voter scan and a census
lookup, and an export issues a submit plus its chunk fetches. It is gathered
through an `AsyncLocalStorage` collector in
`databricks/peopleDbxStatement.client.ts`, which is what lets the client push
an id without the read path threading one back. It is the join key for
warehouse-side latency attribution (statement duration, queue time, cold
starts), so a new read path that bypasses the client will log an empty array
and silently drop out of that analysis.

A failed read still logs the line, at `warn` with the error attached: a
statement that timed out is exactly the sample a cold-start attribution needs,
and dropping it would bias the measurement toward reads that were already
fast. Voter data has one store, so a warehouse failure propagates rather than
degrading to a second answer.

## Ordinary reads stop at the warehouse, they do not leave a statement behind

Every inline read submits with `wait_timeout: '10s'` and
`on_wait_timeout: 'CANCEL'` (`DEFAULT_INLINE_WAIT_SECONDS` in
`databricks/peopleDbxStatement.client.ts`). The warehouse itself stops any
statement still running at the deadline, so a read gives up by being
cancelled rather than by abandoning a request. That is what makes the
`signal` mean something during the submit and what keeps a caller whose own
budget is shorter than the wait from orphaning a statement: there is nothing
left running to cancel, because the warehouse already stopped it.

The 10s is measurement, not taste. Over the 14 days to 2026-12-12 the prod
warehouse answered 809k gp-api statements at an execution p99 of 0.7s; the
1,651 that took more than 10s did so almost entirely on compile and capacity
queueing (median execution of that group was 0.75s), so the reads that cross
the line are waiting in a queue rather than doing heavy work. A read still
waiting at 10s is one the product should retry, and leaving it in the queue
only makes the next read slower.

The one arrival where that trade is genuinely close is the first read after a
long idle, which pays a serverless resume of `waiting_for_compute_duration_ms`
over 5s: 307 reads arrived more than 10 minutes after the previous one, and
7.5% of those crossed 10s, against 0.21% of reads overall. That is a rare,
self-clearing cost — the next read on a resumed warehouse is fast — so it is
retried rather than paid for by holding every other read open. Do not raise
the wait to cover it; if it ever becomes common the fix is a keep-warm or a
retry, not a longer deadline for the 99.8% that are already fast.

A cancelling submit surfaces as `PeopleDbxTimeoutError`, the same typed
timeout the 60s ceiling raises, so every caller maps it the way it already
maps a timeout: `DatabricksVoterService.run` answers a 504
(`VOTER_QUERY_TIMEOUT`), and the resident match turns that into its
retryable `outcome: 'unavailable'`. A warehouse `CANCELED` that reached a
caller unmapped would surface as a 500 and read to the product as a broken
service rather than a retryable read.

A `CANCELED` is only a timeout when nobody aborted. A request that went away
is cancelled at the warehouse too, so it also comes back `CANCELED`, and that
one has to stay a `PeopleDbxClientAbortedError` (499) — answering 504 would
put a superseded read into the >=500 alert filter as a server fault, which is
the whole reason the 499 exists. The client therefore decides the winner by
checking the signal, not by which status happened to arrive first.

Agent reads keep their own shape (`20s` + `CANCEL` + a 30s deadline) and are
unchanged. `startCsvExport` also keeps `wait_timeout: '0s'` and polls: an
export has to outlive the request that asked for it, which is the one case
where a statement must not be stopped at the wait.

## District stats is aggregated on demand, not read from a table

`stats` computes all five dimensions from the voter rows rather than reading a
precomputed table. `buildDistrictStatsSql` is one scan:
`GROUPING SETS` emits a row per bucket per dimension plus a grand-total row from
the empty set, which is where both totals come from. Cost is roughly flat in
district size -- the scan is columnar with predicate pushdown, so fixed overhead
dominates. Measured across districts from ~1k to 23.3M constituents.

This replaced a mirrored `gp_api_district_stats` table that a pipeline refreshed
on its own cadence; rows were observed 24 and 33 days stale, so the panel showed
month-old demographics. Aggregating on demand costs latency in the tail -- a
paired comparison over 293 prod requests put the scan ~40ms behind the keyed
lookup at p50 and ~1s behind at p95 -- and that was accepted for always-current
numbers and one less pipeline dependency.

Bucket labels for education, homeowner and presenceOfChildren are **derived from
`VALUE_MAPPERS`**, not restated, so a change to the filter vocabulary cannot
leave a stats bucket labelled by the old one. Age and income are ranges rather
than a vocabulary, so their boundaries live in the builder. Income labels use an
en dash, which is what the product renders.

An age below the ranges buckets as `Unknown`, not `51+`. The voter table's floor
is 18 today, so that arm matches nothing -- but without it a pre-registrant or a
bad age would fall through into the open-ended bucket and inflate `51+` silently,
which is the one failure mode here a reader of the numbers could not spot.

A district whose scan finds no voters maps to `null`. That absence is
load-bearing: `fetchStatsByDistrictId` turns it into `VOTER_DATA_UNAVAILABLE`,
polls gate on it, and the webapp renders a dedicated "no constituent data for
this office yet" screen rather than a zero-filled one.

`updatedAt` is the time the aggregate ran. It described a snapshot date when the
mirrored table served this, and nothing reads it, so it is a candidate for
removal from the response.

### `districtPopulation` is a second statement, not part of the scan

`findStats` also issues `buildDistrictCensusSql`, a keyed lookup against the
`gp_api_district_census_stats` mart for the district's 2020-census population.
It is a separate statement because the census figure is not a fact about voter
rows -- it counts everyone in the district, registered or not, which is the
whole reason the product shows it next to the L2 record count. The two run
concurrently under `Promise.all`, so the lookup adds no latency next to the
scan.

Three properties of that column shape the code:

- **Coverage is partial.** The mart's voter-block allocation resolves a
  population for some districts and not others, so a `null` population is a
  normal state, not an error. It renders as no row rather than an
  "Unavailable" or a zero. Never let a missing census row influence the
  `null`-vs-stats decision the voter scan alone makes -- that `null` means
  `VOTER_DATA_UNAVAILABLE`, which is a different thing entirely.
- **The value is fractional at source.** Block allocation conserves
  population mass rather than whole persons, so the column holds a real
  number. It is rounded once, here at the service boundary, so no consumer
  has to decide.
- **It is failure-isolated.** A Databricks failure on the census statement is
  caught and folded into that same `null`, because this figure must never
  fail the stats read every contacts card and polls sampling depend on.

That isolation is why the census statement deliberately bypasses `run()`:
that wrapper logs at **error** and translates into an HTTP exception, and a
swallowed failure must do neither -- an error-level line on a request that
returns 200 is an alerting hazard. It calls the client directly and logs its
own `warn`, naming the census lookup so the line is attributable to one of
the two statements. The voter scan keeps `run()` and stays exactly as loud as
every other voter read.

## Census composition: the district's ACS row

`buildDistrictCompositionSql` (`districtCensusSql.util.ts`) reads one row
from `gp_api_district_census_demographics`, a mart gp-data-platform#1203
published, keyed exactly like `buildDistrictCensusSql` (state, district
type, district name; a State district reads the statewide row). ACS 2024
5-year counts allocated from block groups by 2020 population share, so
values are fractional and run about 2.4% under, like `district_population`.
No MOEs, no medians. Adults by census sex and age band
(`population_{male,female}_*`) are there for weighting;
`priorities/util/censusSexAge.util.ts` turns them into shares, and
`buildRespondentCellsSql` puts `Age_Int` in the same bands
(`ADULT_AGE_BANDS`). Census sex is male/female, matching `Gender`'s
`M`/`F`; a blank `Gender` (about 1% of voters) sits the dimension out.
The weighting and district-cell reads (`findWeightingInputs`,
`findDistrictCells`) select it beside their own statements.

`ACS_COUNT_COLUMNS` is the hand-kept column list it selects. A suppressed
figure maps to `null`, never `0`.

Like the census lookup in `findStats`, these reads call the client
directly rather than `run()`: the caller folds any failure, and a missing
district row, into "unknown" on a 200, so an error-level line would be an
alerting hazard.

`Census_Block_Group_Geoid` is on `gp_api_voters` (and so
`gp_api_constituents` and `gp_api_consumer_only_people`), keyed like the
block group mart, Connecticut included. It is there for geographic
targeting later; today only this read uses it.

## Resident comments: one district's rows, from a table named in config

`ResidentVoiceQueryService.findForDistrict` reads what residents of a
district have said (`residentVoicesSql.util.ts`), for the Serve welcome's
map. The table is the data team's and sits in a sandbox schema until they
publish it, so its `catalog.schema.table` name comes from
`RESIDENT_VOICES_TABLE` (default
`goodparty_data_catalog.sandbox.pro_district_resident_voices`). Its
`district_id` is the election database's district id, the same id every
read here is scoped by. Only the columns that choose and show a comment are
selected: never the table's user or campaign ids, topic or dates. It is not
a voter read, so it writes no `people-db voter read` line. It throws like
any read here; `src/residentVoices/` is the caller that turns a failure into
an empty answer (`src/residentVoices/AGENTS.md`).

## Random samples: a seeded slice, not a sort

`samplePeople` (`buildSampleSql`) cuts the population to a 1/divisor slice by
`pmod(xxhash64(id, seed), divisor) = 0`, then orders only the slice by
`xxhash64(id, seed), id` before `LIMIT`. Sorting everyone by the hash measured
3-6s; the slice keeps the sort to a few times the request, and measured no
slower than the unordered `LIMIT` it replaced. The `ORDER BY` is what makes it
random: without it `LIMIT` takes the slice rows Spark scans first, which
follow file layout. A pool under six times the request has no slice (divisor
1), and the whole pool is ordered by the hash instead.

The divisor is sized from the pool so the slice holds about three times what
was asked for. A slice that still comes back short is widened once to half
the divisor, then to the whole pool. A pool smaller than the request is a 400
("Not enough non-excluded constituents"), never a short sample.

Two kinds of draw share it:

- **District-wide** (polls): no `filters`. The pool is the district stats
  total, cell phone forced on unless the caller turns it off.
- **Within an audience** (a list saved as a sample): `filters`, plus the
  `idOverrides` / `contactsMadeIdOverrides` / `search` a count of the same
  audience carries. The pool is a `COUNT(*)` over that same scope, because the
  stats total describes the district, not the audience. Nothing is forced on
  top: the audience already says how it is reached, and a forced cell cut
  would make the count and the draw read different rows.

A weighted draw (`weights`, set by gp-api only: the civic panel's census
steering) keeps the same slice and orders it by `-ln(u) / w` instead, `u`
the seeded hash's low 32 bits over 2^32 (offset half a step), `w` each
row's weight from `sampleWeightSql` (`districtCensusSql.util.ts`): the
product of bound age band, gender and tract factors, held within the
weights' bounds, 1 for a value with no factor. The smallest n keys are a
weighted draw without replacement (Efraimidis and Spirakis) from the slice,
which holds about three times the request, so how far a draw can lean is
bounded by the slice as well as the weights.

The seed rotates every minute by default. A caller that passes `seedKey`
(the list sample uses the proposal key) gets the same people, row for row,
whenever it asks of the same pool. The pool moves when the mart refreshes or
the excluded ids change, so a saved sample still freezes the ids it got
rather than redrawing on read.

## Street lines come from AddressLine

Anything needing a street line reads `Residence_Addresses_AddressLine`, which
holds the whole CASS-standardized line, directions included — the stop's
frozen `displayAddress` and the door-knocking unit key both do. Do not compose
a line from the parsed components (house number, the two direction columns,
street name, designator). Naming a census tract is not a street line:
`buildTractPlacesSql` counts residents per street name and designator to
name the tract after its busiest street ("around Haywood Rd").

The unit key used to compose the line from components, and wherever the
directionals came back empty `1234 S Main St` and `1234 N Main St` in one ZIP keyed
identically and were **one door** to `residents()`, which merged two
households' rosters. Salt Lake City is where it is impossible to miss: the
grid puts the information in the directions, so `1234 S 5678 W` keyed — and
printed on the walk sheet — as `1234 5678`. AddressLine is one column instead
of five and already carries the standardized spelling.

## Door knocking: the query returns rows, the shaping happens here

`databricksVoterSql.util.ts` produces **rows**; the cap check and the roster
shaping happen in module-level functions in `voterDoorKnocking.service.ts`.
That placement is deliberate and the one thing to preserve if you touch this:
the reject-rather-than-truncate rule below is a correctness invariant, not a
query implementation detail, and it belongs beside the shaping rather than
inside whatever produced the rows.

The pieces of the key that must agree across producers come from
`@goodparty_org/contracts` (`DOOR_KNOCKING_UNIT_KEY_COLUMNS`, its legacy twin,
and `HOUSEHOLD_KEY_RESIDENCE_COLUMNS`), so a key composed when a route was
frozen matches one composed now. Each component is `cast(... AS STRING)`
inside the `coalesce`, so the legacy key composes the way it always has.

A route freezes all of its keys in one transaction, so a `residents()` request
carries either the current three-column key or the legacy seven-column one, and
the query selects the matching key expression rather than OR-ing both. The
projection matters as much as the predicate: callers look their own stored keys
up in the result, so a legacy request has to come back keyed the legacy way —
return the current key for it and every address silently misses, which reads at
the door as the whole route having moved away.

The pack is the one read that does not use the inline path.
`PeopleDbxStatementClient.query()` accumulates every chunk before returning,
which for a whole district is an unbounded materialization, so
`DatabricksVoterPackService` reads CSV through external links and parses one
chunk at a time into the encoder.

The encoder still keeps every person (~65 bytes of heap each), so a pack is
refused with `VoterPackTooLargeError` when the export reports more than
`MAX_PACK_ROWS` (3M) rows, before any chunk is read. A statewide district on
`constituents` is ~21.5M rows, and building one exhausted the heap of the
gp-api task serving it. The door-knocking stream logs that refusal at `warn`,
outside the paging build-failure event.

### The resident projection is wide, and that is deliberate

`residents()` returns eleven demographic columns (`Voter_Status`,
`Marital_Status`, `Presence_Of_Children`, `Veteran_Status`,
`Homeowner_Probability_Model`, `Business_Owner`, `Education_Of_Person`,
`Estimated_Income_Amount_Int`, `Language_Code`,
`EthnicGroups_EthnicGroup1Desc`, plus a computed
`("StateVoterID" IS NOT NULL) AS "registered"`) on top of name/age/party/phones,
so the door can show a canvasser who they are talking to.

`registered` is computed rather than selected raw on purpose: it is the pack's
own definition of the word (`voterPack.service.ts` derives `registered` the same
way), and it keeps a raw state voter id out of a payload with no use for one.
Note the `Person` contract's `registeredVoter` is a hardcoded `'Yes'` that reads
no column at all — don't reach for it as a model.

Display mapping is **not** duplicated here. The service calls the same exported
mappers `/v1/contacts` person detail uses
(`utils/transformToPersonOutput.util.ts`), so `Inferred Married` reaches a door
as "Likely Married" and `Completed Graduate School Likely` as "Graduate Degree",
worded identically in both products. Two of those mappers are **presence-only**
— `mapVeteranStatus` and `mapBusinessOwner` return `'Yes'` or null, because the
columns hold a value meaning yes or nothing at all — so absence is
indistinguishable from unknown and no consumer may render "No" for them.
`mapLanguage` used to be a third case, returning `'Other'` for an absent value
— at a door that told a canvasser someone speaks something other than English
or Spanish on the strength of an empty column, so the service guarded it. It
returns null for an absent value now, alongside the language filter's split of
'Other' from 'Unknown', and the guard is gone. A present but unrecognized value
is still `'Other'`.

## Draining a whole audience: keyset pages, not OFFSET

A page is `ORDER BY id LIMIT n OFFSET m`, so a reader walking a whole list
re-sorts and skips everything before each page. `ListPeopleDTO.afterId`
(`findContactsForFilter`'s `afterId`) pages by keyset instead:
`AND id > :afterId ORDER BY id LIMIT n`, no OFFSET, ungrouped reads only.
Each page is still one statement over the district (with the overlay join
where there is one), but a top-n after a cursor rather than a deep sort and
skip. Email outreach's prepare reads its audience this way, with `skipCount`.
It relies on one row per `id`: the contact overlay view folds a person's
upload rows into one, which is also why it ANDs `is_new` across them. That
holds across the two layers too: an office that imported a person AND holds
them as a resident gets **one** row for that `id`, not one per layer (see
"Residents join the read").

## Reject rather than truncate — do not "fix" this into pagination

Both `evaluate()` and `residents()` deliberately fail the whole request rather
than return a partial roster, via `LIMIT cap + 1` and a `BadRequestException`
when the extra row comes back. A truncated roster sends a canvasser to the wrong
doors, which is worse than an error. Any change that silently caps, paginates or
drops residents here is a correctness regression, not a performance win.

The walkable-area pick (the test seed's tract draws, through
`ContactsService.walkableAreaWithin`) does not go through either.
`walkableArea()` (`buildWalkableAreaSql`) picks its doors in the warehouse over every
eligible rooftop household in scope (or one tract): households into 200m
cells, the densest 3x3 block of cells as the seed, the `households` nearest
that block's center. Only the picked doors come back, as a position and
resident ids, so it has no cap to reject or truncate at, and no scan-order
slice decides where a large district's doors are.

Related arithmetic worth knowing: `residentsCap = targetPersonIds.length * 10`,
applied as `LIMIT residentsCap + 1`. The cap bounds the _result_, never the
scan. It exists to reject rather than truncate, not to make the query cheap.

## Agent reads

Chat and background use `query/peopleDataQuery.ts` through `PeopleDataService`.
`PeopleDatasetService.resolveAgentScope` checks the authorized org, the product
(active Serve office or Pro Win campaign), the owner’s consumer-data flag and
the override or position district. No district means no read; a statewide
office is eligible only with an explicit matching State district mapping.

Serve joins the live organization contact overlay when the owner flag is on
and the organization has matched uploads. `people_data` exposes only its fixed
product-visible projection, with bound district and state
predicates inside the server relation. The model’s SELECT cannot add tables or
functions; predicates use the same visible fields and bound literals. A row
read does not require `COUNT(*)`. A read fetches up to 500 rows plus one to
check the row limit. It returns a prefix of whole rows within 8 KiB of
serialized UTF-8 JSON, including columns and flags. `truncated` is true if
any rows were omitted by either limit. The warehouse cancels at 20 seconds;
the agent read has a 30-second deadline.

Warehouse failures return generic unavailability and emit one
`people-db agent statement failed` error log and an errored Databricks span.
Unexpected statement construction failures and result shape violations
outside the client emit one `people-db agent read failed` error log and
increment `people_data.agent_read_failure.count` by operation and category.
Diagnostics never include SQL, parameters, warehouse error bodies or causes,
or result contents. A caller abort propagates without a statement failure log.
If the separate best-effort cancellation fails, it emits one
`people-db agent statement cleanup failed` warning with no vendor details and
never changes the original timeout or abort. Missing scope, valid empty
results, suppressed aggregates and rejected model SQL are not operational
failures.

`describe_people_data` reads column metadata for the same projection from the
selected mart; it never samples records. `get_district_issue_signals` is a fixed
aggregate over modeled score columns, with coverage floors and no row-level
scores or model-selected dimensions. For Serve with the overlay,
`get_uploaded_contact_counts` counts uploaded contacts and uploaded email
addresses without making those fields queryable.

Chat SSE and stored chat messages use receipts for private people tool
payloads. Background runs store calls and results as ordinary messages for
retry replay and staff-only admin run detail. Agent logs and telemetry omit
private tool payloads. See [the decision](../../../../docs/adr/2026-12-03-agents-share-scoped-people-data-tools.md).

### Test-owned organizations read stand-in identities

When the organization's owner is a synthetic test user (`isTestUser`: the
`@test.goodparty.org` users `createTestUser` and the judge make, and the
`qa-<uuid>` fixture users), `resolveAgentScope` sets `fakeIdentities` and
`query/fakeIdentities.ts` swaps `FirstName`, `LastName`,
`Residence_Addresses_AddressLine` and both phone columns for made-up values
in the scoped projection, before the model's SELECT runs. Its WHERE,
GROUP BY and ORDER BY see only the stand-ins, so no SQL it can write reaches
a real value, and a name it was shown finds the same row again. Each
stand-in is a hash of the real value into a small built-in list, so it is
the same on every read; first names follow `Gender`, phones keep the area
code and fall in 555-0100 to 555-0199, blanks stay blank. Every other
column is real, and so is any count that neither groups nor filters on a
swapped column. Staff `@goodparty.org` accounts and
test-mode orgs read real values. This exists because eval replies land in
public PR comments, logs and CI artifacts from this public repo. See
[the decision](../../../../docs/adr/2026-12-07-test-owned-agents-read-stand-in-voter-identities.md).

## Testing

All tests here are **mock-based** — nothing in this module talks to a
warehouse. `databricks*.util.test.ts` asserts the generated Spark string and
its bound parameters; the `databricks/` services are tested against a stubbed
`PeopleDbxStatementClient` (and a stubbed `fetch` for external-link chunks);
the `services/` delegates are constructed directly with a stubbed Databricks
service and a `measure`-passthrough read log. Keep new tests in this module to
that pattern — don't reach for `useTestService()` here, it boots gp-api's own
Postgres, which holds no voter data.

Route-level coverage lives with the routes (`src/contacts/tests/`,
`src/voters/`, `src/doorKnocking/`), where tests spy on the `services/` methods
by name. Those spies are the reason the delegate classes keep their names and
signatures rather than callers reaching into `databricks/` directly.

## Key files

| Path                                            | Purpose                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `databricks/voterReadLog.service.ts`            | Times each read and emits the `people-db voter read` line                                                  |
| `databricks/peopleDbx.config.ts`                | `PEOPLE_DATABRICKS_*` resolution; catalog/schema/hostname constants                                        |
| `databricks/peopleDbxStatement.client.ts`       | Statement Execution API: inline JSON, CSV external links, polling                                          |
| `databricks/databricksVoterSql.util.ts`         | Spark SQL builders + the bound-parameter/inlining rules                                                    |
| `databricks/databricksVoter.service.ts`         | List/person/aggregates/stats/sample/precincts + door-knocking rows                                         |
| `databricks/databricksVoterDownload.service.ts` | Streaming CSV export over external links                                                                   |
| `databricks/databricksVoterPack.service.ts`     | Voter pack built from CSV chunks (never the inline path)                                                   |
| `peopleQuery.module.ts`                         | Nest module: provides/exports all voter query services                                                     |
| `voter.types.ts`                                | Hand-maintained `Voter` row shape + `USState`                                                              |
| `voter.select.ts`                               | Column shapes, incl. `DOWNLOAD_COLUMNS` (curated CSV export)                                               |
| `partySource.ts`                                | How L2 fills party per state (registration, primary ballot, modeled); the one source for every party label |
| `services/voterQuery.service.ts`                | List/search/person/aggregates/overlap/sample/precincts                                                     |
| `services/voterDownload.service.ts`             | Streaming CSV export (`streamPeopleCsv`)                                                                   |
| `services/stats.service.ts`                     | District aggregate stats from the voter rows; census composition                                           |
| `databricks/districtCensusSql.util.ts`          | Census mart SQL: population, ACS composition, people's block groups, model cells                           |
| `databricks/residentVoicesSql.util.ts`          | Resident comments: the configured table, the statement and its row mapper                                  |
| `services/residentVoiceQuery.service.ts`        | A district's resident comments, unpicked                                                                   |
| `services/peopleDataset.service.ts`             | Which people table an organization reads (`PeopleDataset`)                                                 |
| `services/electionDistrict.service.ts`          | District resolution/scoping, from `src/electionDb/`                                                        |
| `services/voterDoorKnocking.service.ts`         | Door-knocking cap guards + roster shaping                                                                  |
| `services/voterPack.service.ts`                 | Encoded voter-pack build/read                                                                              |
| `services/voterRecommendedLists.service.ts`     | Recommended-list counts + door precinct ranking                                                            |
| `schemas/filters.schema.ts`                     | Zod filter input schema                                                                                    |
| `utils/valueMappers.util.ts`                    | Wire value → the value the voter file stores                                                               |
| `utils/packEncoder.utils.ts`                    | Pack encoding; inverts `VALUE_MAPPERS` into pack bytes                                                     |
| `utils/transformToPersonOutput.util.ts`         | Display mapping shared by contacts and the door                                                            |
| `util/hash.util.ts`                             | `hash32`, the murmur hash behind the random-sample seed                                                    |
