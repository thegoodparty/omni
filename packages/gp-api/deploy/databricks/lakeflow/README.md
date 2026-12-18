# gp-api CDC to Databricks (Lakeflow Connect)

gp-api's Aurora database (`gpdb`, schema `public`) is copied into Databricks by one Lakeflow Connect integrated CDC pipeline per environment. The copy is usually a few minutes behind Postgres. dbt reads it through the `gp_api` source, and the `stg_gp_api__*` views are what analysts use.

| Env | Cluster | Pipeline | Destination | Connection |
|---|---|---|---|---|
| dev | `gp-api-db` | `gp-api-dev-cdc` | `raw.gp_api_dev` | `gp_api_cdc_dev` |
| prod | `gp-api-db-prod` | `gp-api-prod-cdc` | `raw.gp_api` | `gp_api_cdc_prod` |

Federation (`../federation/README.md`) is a separate, live path and stays. gp-api's people reads use it because they need uploads to show at once.

## Architecture

```
pipeline (Databricks serverless, continuous)
  -> NLB gp-api-db-<env>-replication (internet-facing, 5432, Databricks serverless ranges only)
  -> Aurora writer IP (kept current by the IP-sync Lambda every 5 minutes)
  -> publication databricks_lakeflow (FOR TABLES IN SCHEMA public)
     slot databricks_lakeflow (pgoutput), role databricks_lakeflow
  -> raw.gp_api_dev / raw.gp_api, written as sp_gp_api_dev_loader / sp_gp_api_loader
```

Where each piece lives:

| Piece | Where |
|---|---|
| Parameter groups (`wal_level = logical`, `max_slot_wal_keep_size`), replication NLB, IP-sync Lambda | `deploy/index.ts`, `deploy/components/databricks-replication.ts` |
| Role, grants, publication | migration `20261125210000_add_databricks_lakeflow_replication` |
| CI guard (primary keys, publication shape) | `scripts/check-databricks-lakeflow.sql` |
| Replication slot | `create-gp-api-cdc-slot.sh` in this folder, run by hand |
| Pipelines, loaders, schemas, grants | gp-terraform-dataplatform `gp_api_cdc.tf`, `raw_sources.tf` |
| Unity Catalog connections, the role's password | By hand (gp-terraform-dataplatform README) |
| Staging views and sensitivity tags | gp-data-platform `dbt/project/models/staging/gp_api/`, `__sources.yaml` |
| Alerts (slot lag, NLB health, IP-sync Lambda) | `deploy/components/alerting/replication-alerts.ts` |

Owners: the data team owns the pipeline, Terraform and dbt. The gp-api team owns the Aurora side.

## Rules

- **Every table in `public` needs a primary key.** Under the publication, Postgres rejects `UPDATE` and `DELETE` on a table with no replica identity. CI fails on such a table.
- **Every column is loaded.** Nothing is excluded in the pipeline. `raw.gp_api` is readable only by raw's roles (`pii_viewer`, `transformer`, `dbt_cloud`). Analysts read the staging views, which list their columns, and tags on the `gp_api` source mask sensitive ones. Do not add a column to a staging view without deciding its `sensitive` tag.
- **A new table** joins the publication by itself. The pipeline picks it up at its next restart, or within about 6 hours. dbt's warn-level test `assert_gp_api_mirror_tables_covered` flags it until it has a staging model or is listed as out of scope.
- **Adding or dropping a column, or a truncate,** makes the pipeline restart and fully reload that table. On dev on 2026-12-17 this took about 7 minutes from the `ALTER TABLE` to the new column in Databricks. Each restart pauses every table for a few minutes.
- **Enhanced logical replication stays off.** Turning it on, or a major version upgrade, invalidates the slot.

## Health checks

```sql
-- Postgres (psql service=gpapi-<env>): the slot is active and its backlog is small
SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)) AS behind
FROM pg_replication_slots WHERE slot_name = 'databricks_lakeflow';
```

```bash
# Pipeline state and recent updates
databricks api get /api/2.0/pipelines/<pipeline id> | jq '{state, latest_updates: .latest_updates[0:3]}'
```

```sql
-- Databricks: recent errors in the pipeline's event log
SELECT timestamp, origin.flow_name, message
FROM raw.gp_api.gp_api_cdc_event_log
WHERE level = 'ERROR' AND timestamp > now() - INTERVAL 1 DAY
ORDER BY timestamp DESC;
```

The pipeline can stay `RUNNING` while one table fails. Check the event log, not only the state.

## Procedures

### A table is stale

1. Find its errors in the event log (query above, filtered on the table name).
2. If the log says a full refresh was requested, wait for it. It is usually applied within 10 minutes.
3. Otherwise, refresh it by hand. Continuous mode rejects a selective refresh, so switch the pipeline to triggered mode for one update:
   1. `databricks api get /api/2.0/pipelines/<id> | jq .spec > spec.json`.
   2. PUT the spec back with `continuous` set to `false`. The PUT must include `run_as` (`{"service_principal_name": "<loader application id>"}`), or it is rejected.
   3. `databricks pipelines start-update <id> --json '{"full_refresh_selection": ["<table>"], "refresh_selection": [<every other table>]}'`. Take the table names from `pg_class` in Postgres, not from Databricks, which keeps dropped tables.
   4. When the update is `COMPLETED`, PUT the spec back with `continuous` set to `true`. This matches Terraform.

A change to which columns or tables the pipeline selects needs the same steps in the same sitting as its Terraform apply. Otherwise the pipeline stops with `CANNOT_CHANGE_COLUMN_SELECTION_WITHOUT_FULL_REFRESH`, as it did for about 22 hours on 2026-12-17.

### Rotate the role's password

1. Generate a password and keep it in 1Password.
2. `ALTER ROLE databricks_lakeflow PASSWORD '<new>'` on the environment's database.
3. Edit the password on the connection `gp_api_cdc_<env>` in Catalog Explorer.
4. Stop and start the pipeline, then check that the slot is `active`.

### The slot is invalidated or lost

This happens when retained WAL passes `max_slot_wal_keep_size`, when enhanced replication changes, or after a major upgrade. The pipeline fails with a slot error.

1. Stop the pipeline.
2. `SELECT pg_drop_replication_slot('databricks_lakeflow');` if it still exists.
3. Run `create-gp-api-cdc-slot.sh <env>`.
4. Start the pipeline with a full refresh of every table: `databricks pipelines start-update <pipeline id> --full-refresh`. Prod reads about 17 GB.

### Remove a pipeline

Delete the pipeline first (remove the env from `gp_api_cdc_connected_envs` in Terraform). Then drop the slot at once: `SELECT pg_drop_replication_slot('databricks_lakeflow');`. An unread slot keeps WAL until the cap.

### Before a major Aurora upgrade

Stop the pipeline and drop the slot. After the upgrade, recreate the slot and run a full refresh, as for a lost slot.
