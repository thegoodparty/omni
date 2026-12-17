# src/residentVoices/

`GET /v1/resident-voices`: the comments the Serve welcome's map flies
between, for the office in `X-Organization-Slug` (`@UseOrganization()`, an
`eo-` org or 400, no feature flag). Response, contracts'
`ResidentVoicesResponseSchema`:
`{ voices: { id, quote, lat, lon, synthetic }[], syntheticCount }`, six at
most (`RESIDENT_VOICES_MAX`).

- **It never fails the welcome.** No district, a missing table, no grant, a
  bad table name, or a read slower than `RESIDENT_VOICES_TIMEOUT_MS` (4000)
  is a 200 with `{ voices: [], syntheticCount: 0 }` and a `warn` line
  (`resident voices read failed` or `resident voices read timed out`). The
  webapp skips the map on an empty list. A read that works logs
  `resident voices read` with its counts.
- **The rule is `pickResidentVoices`**, the design's `pickVoices`: real
  comments first (not synthetic, source not `311`, tier not 4,
  `location_status` `verified_in_district`, has a point), by tier then
  `display_rank`; then the district's synthetic rows by `display_rank` until
  there are six. Tier 4 is someone asking for their own project, permit,
  business or event: real, but not what residents are saying (Olly Farshi,
  Nov 30).
- **Nothing else crosses.** The statement selects no name, user or campaign
  id, topic or date, and the response carries no source or tier. The point is
  already fuzzed in the table. Every card looks the same; `synthetic` exists
  only so the map can say under itself when the comment on screen is
  synthesized.
- **The district** is the org's, resolved by
  `OrganizationsService.getDistrictAndLevelForOrgSlug`. Its `id` is the
  table's `district_id`: both are the election database's district id.
- **The read** is `ResidentVoiceQueryService` in `src/peopleDb/`, on the
  people Databricks identity, from the data team's published table,
  `mart_gp_api.gp_api_district_resident_voices`, in preview, dev and prod
  alike. `RESIDENT_VOICES_TABLE` names another table when set
  (`src/peopleDb/AGENTS.md`, "Resident comments"). A row with
  `is_synthetic` true is synthesized data, not a real resident's comment,
  and most districts have only those.
  `docs/adr/2026-12-17-resident-comments-read-from-the-published-mart-table.md`.
- **Never copy rows from the table** into the repo, a fixture or a log. The
  tests (`tests/residentVoices.routes.test.ts`) stub
  `PeopleDbxStatementClient.query` with invented text.
