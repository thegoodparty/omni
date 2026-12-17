---
title: Resident comments are read live from the data team's mart_gp_api table, named in code, and never fail the welcome
status: active
decided_by: [agent]
date: 2026-12-17
code: ['#PR_NUMBER']
scope:
  - packages/gp-api/src/residentVoices/**
  - packages/gp-api/src/peopleDb/databricks/residentVoicesSql.util.ts
  - packages/gp-api/src/peopleDb/services/residentVoiceQuery.service.ts
  - packages/contracts/src/residentVoices/**
supersedes: [2026-11-25-resident-comments-read-live-from-databricks.md]
superseded_by:
---

# Resident comments are read live from the data team's mart_gp_api table, named in code, and never fail the welcome

## Decision

`GET /v1/resident-voices` reads the office's district's rows from
`goodparty_data_catalog.mart_gp_api.gp_api_district_resident_voices` on each
request, through the people Databricks identity
(`PeopleDbxStatementClient`), and picks the six to show in gp-api. That name
is the default in code, so preview, dev and prod read it with nothing set.
`RESIDENT_VOICES_TABLE` still names another table when set. The table's
`district_id` is the election database's district id, so no crosswalk is
kept. Any failure, and a read slower than about four seconds, answers
`{ voices: [], syntheticCount: 0 }` with a warning, and the welcome goes on
without its map. Nothing about a comment but its words, a fuzzed point and
whether it is synthesized leaves gp-api.

## Context

The earlier record defaulted to a sandbox table the people identity could
never select from, so every environment answered empty and no winner saw
the map. The data team published the comments into `mart_gp_api` on
2026-12-16 (gp-data-platform#1530), the schema that identity already reads
through the `mart_gp_api_readers` group. Checked 2026-12-17 as that identity
(`gp_api`): about 606,000 rows over about 98,600 districts, 6 to 102 a
district, every column the statement selects present, and one district's
read back in under a second. About 96% of the rows are written examples
(`is_synthetic`). The table is no longer small, but a read is still one
district's rows.

## Alternatives rejected

- **Set `RESIDENT_VOICES_TABLE` in the deploy config and keep the old
  default.** One value, the same in every environment, set in three places
  and again on each laptop, while the code went on naming a table nothing
  can read.
- **Drop the variable and fix the name in code.** The override costs
  nothing, and a table the data team moves again can be followed with a
  setting while the release that changes the default catches up.
- **Copy the table into gp-api's Postgres**, **let a failed read fail the
  request**, or **send every row and pick in the browser.** Rejected in the
  earlier record for reasons that still hold: a second pipeline for one
  screen, a welcome the map could block, and source and tier crossing to
  the client.

## Revisit if

The comments are shown anywhere a visit repeats (a Serve home card, a page):
a read per view would then want a cache or a mart keyed for it.
