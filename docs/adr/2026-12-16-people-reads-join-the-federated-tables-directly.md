---
title: People reads join gp-api's federated tables directly instead of a dbt overlay view
status: active
decided_by: [swain]
date: 2026-12-16
code: ['#4605']
scope:
  - packages/gp-api/src/peopleDb/databricks/databricksVoterSql.util.ts
  - packages/gp-api/src/peopleDb/services/peopleDataset.service.ts
  - packages/gp-api/src/peopleDb/databricks/peopleDbx.config.ts
supersedes:
  - 2026-10-29-people-reads-join-the-contact-overlay-at-read-time.md
  - 2026-12-12-residents-join-the-people-read-as-their-own-provenance.md
superseded_by:
---

# People reads join gp-api's federated tables directly instead of a dbt overlay view

## Decision

`contactOverlayTable` joins gp-api's Postgres in the SQL gp-api writes, over
the deploy environment's foreign catalog (`gp_api_pg_dev` in dev and previews,
`gp_api_pg` in prod), and not through a dbt view.
There is no gp-data-platform change: the upload fold that the
`gp_api_contact_overlay` view ran now lives in gp-api, and the resident branch
joins `civic_panel_membership` -> `managed_civic_panel.organization_slug` ->
`user` -> `resident_profile` in the same statement.

One repo owns the read, so a new column on the people read is a gp-api-only
change, and the overlay's shapes need no second owner to keep in step.

Precedence per column is `resident > upload > L2` for name, email, phone,
address line, city and ZIP (the resident's typed name wins). A resident has no
landline, so a landline stays an upload's or L2's. `ContactSource` says
`residentSignup` for a resident who minted their own id. (This record's
ContactIsNew rule is superseded: see 2026-12-17, source is where the record
came from.)

`public.user` reads through the table-level grant #4611 restored once it
dropped the two secret columns; before that it was a column-granted table and
the federation connector could not load it at all, which is why the branch
temporarily needed a view over the safe columns.

## Context

The overlay was a dbt view (`mart_gp_api.gp_api_contact_overlay`) folded over
gp-api's `contact_upload_match` and `contact_upload`. #4587 added the resident
columns behind `PEOPLE_DBX_RESIDENT_LAYER`, assuming that view would carry
them.

Reproducing against dev Databricks showed one thing the view had hidden: the
connector fails `LOAD_TABLE` on `public.user` even though the selected columns
are granted (it loads the whole table's schema before pruning), so a
`GRANT SELECT (resident_person_id)` on `user` cannot work. The read uses the
Terraform-managed foreign catalogs `gp_api_pg_dev` / `gp_api_pg`, the same
ones the dbt view reads, so gp-api's service principal already holds
`USE_CATALOG`, `USE_SCHEMA` and `SELECT` on them.

## Alternatives rejected

- **Keep the dbt view and add residents to it.** Needs a gp-data-platform
  change to land in step with every gp-api read change, and the view cannot
  solve the `user` column-grant load failure.
- **Grant `SELECT (resident_person_id)` on `user`.** The connector cannot load
  a column-granted table at all, so the grant changes nothing.
- **A view over `user`'s safe columns.** What #4605 first shipped. It went when
  #4611 dropped `password` and `password_reset_token` and restored the
  table-level grant, which is what the view existed to work around.
- **`remote_query()` TVF.** Needs `USE_CONNECTION` for gp-api's service
  principal in another repo and inlines SQL as a string.

## Revisit if

The agents' mart views (`serve_agent_contact_overlay`,
`win_agent_contact_overlay`) still read the dbt `gp_api_contact_overlay`; they
need their own follow-up, or the dbt view stays if it is still read.
