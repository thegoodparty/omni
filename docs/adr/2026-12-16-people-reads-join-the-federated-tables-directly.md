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
  - packages/gp-api/prisma/schema/migrations/20261216070000_user_resident_identity_view
supersedes:
  - 2026-10-29-people-reads-join-the-contact-overlay-at-read-time.md
  - 2026-12-12-residents-join-the-people-read-as-their-own-provenance.md
superseded_by:
---

# People reads join gp-api's federated tables directly instead of a dbt overlay view

## Decision

`contactOverlayTable` joins gp-api's Postgres in the SQL gp-api writes, over
the foreign catalog selected by `PEOPLE_DBX_FEDERATION_CATALOG`
(`gp_api_dev_catalog` / `gp_api_prod_catalog`), and not through a dbt view.
There is no gp-data-platform change: the upload fold that the
`gp_api_contact_overlay` view ran now lives in gp-api, and the resident branch
joins `civic_panel_membership` -> `managed_civic_panel.organization_slug` ->
`user_resident_identity` -> `resident_profile` in the same statement.

One repo owns the read, so a new column on the people read is a gp-api-only
change, and the overlay's shapes need no second owner to keep in step.

Precedence per column is `resident > upload > L2` for name, email, phone,
address line, city and ZIP (the resident's typed name wins). A resident has no
landline, so a landline stays an upload's or L2's. `ContactSource` says
`residentSignup` for a resident and `ContactIsNew` stays false for them.

`public.user_resident_identity` is a view over the safe `user` columns
(`id`, `resident_person_id`, `first_name`, `last_name`, `email`, `phone`),
because the federation connector cannot load a table that has only
column-level grants. Its migration must run in an environment before
`PEOPLE_DBX_RESIDENT_LAYER` is turned on there.

## Context

The overlay was a dbt view (`mart_gp_api.gp_api_contact_overlay`) folded over
gp-api's `contact_upload_match` and `contact_upload`. #4587 added the resident
columns behind `PEOPLE_DBX_RESIDENT_LAYER`, assuming that view would carry
them.

Reproducing against dev Databricks showed two things the view had hidden: the
connector fails `LOAD_TABLE` on `public.user` even though the selected columns
are granted (it loads the whole table's schema before pruning), so a
`GRANT SELECT (resident_person_id)` on `user` cannot work; and the connector
catalogs are `gp_api_dev_catalog` / `gp_api_prod_catalog`, not the
`gp_api_pg*` the Terraform still names.

## Alternatives rejected

- **Keep the dbt view and add residents to it.** Needs a gp-data-platform
  change to land in step with every gp-api read change, and the view cannot
  solve the `user` column-grant load failure.
- **Grant `SELECT (resident_person_id)` on `user`.** The connector cannot load
  a column-granted table at all, so the grant changes nothing.
- **Table-level `SELECT` on `user`.** Would expose `password` and
  `password_reset_token`; the whole reason the table is column-granted.
- **`remote_query()` TVF.** Needs `USE_CONNECTION` for gp-api's service
  principal in another repo and inlines SQL as a string.

## Revisit if

The agents' mart views (`serve_agent_contact_overlay`,
`win_agent_contact_overlay`) still read the dbt `gp_api_contact_overlay`; they
need their own follow-up, or the dbt view stays if it is still read.
