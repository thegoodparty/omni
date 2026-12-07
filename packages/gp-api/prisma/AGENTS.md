# Prisma

Postgres schema, migrations, and the Prisma client surface. Schema is split per-model under `schema/` (Prisma's multi-file schema feature). Migrations are immutable once applied.

## Key files

| Path                                    | Purpose                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `schema/schema.prisma`                  | Generators (`prisma-client-js`, `prisma-json-types-generator`) and datasource       |
| `schema/<model>.prisma`                 | One file per model (`campaign.prisma`, `organization.prisma`, etc.)                 |
| `schema/migrations/<timestamp>_<name>/` | Applied migrations — **never edit, never delete**                                   |
| `schema/migrations/migration_lock.toml` | Prisma's lock — committed                                                           |
| `schema/<model>.jsonTypes.d.ts`         | Hand-maintained TS types for `Json` columns (avoid creating new ones — see Rule 25) |

## Patterns

- **One model per file.** When adding a model, create `schema/<modelName>.prisma`. Don't append to `schema.prisma`.
- **The PrismaBase pattern is mandatory** for services backed by a model — see root `CLAUDE.md`.
- **Migrations**: `npm run migrate:dev` creates and applies one locally. `npm run migrate:reset` wipes the local DB and re-seeds. Never run reset against a non-local database.
- **Pending-migration check** runs on every `npm run start:dev` via `scripts/check-pending-migrations.ts`. If you see the yellow warning banner, run `migrate:dev` before continuing.
- **`prisma-json-types-generator`** turns `Json` columns into typed fields if you have a matching `<model>.jsonTypes.d.ts` and a `///` comment annotation in the `.prisma` file (e.g. `/// [CampaignData]`). The generator is run as part of `npm run generate`.

## PMF runtime compatibility

The runtime compatibility migrations add product-side evidence without
stopping PMF dispatch or settling in-flight research. The SQL backfills
tracker coverage, retired research outcomes, agenda publication, and briefing
and ordinance run timestamps. After the final PMF drain check, the runtime's
strict deploy backfill reconciles that snapshot and fails queued or running
research still tied to PMF runs before recording its strict marker. Keep the
compatibility migrations in runtime's migration history. The SQL opposition
backfill can recover the roster count from either
engine's input; it only stamps opponent provenance from valid inline native
artifacts. Both the SQL backfill and the app's provenance repair allow five
seconds after the persistence stamp for legacy opponent inserts, since the
legacy writer stamps the plan before it creates its rows. The app backfill
handles S3 artifacts, and ambiguous opponent rows remain unmarked.

Opponents default to manual. A delete statement on the plan's opponents marks
its transaction as a roster replacement, so inserts that follow it are
generated even when old writers omit `generated`. Compat writers set
`generated` explicitly and store the producing run ID on generated rows.
Legacy deletes skip manual and compat-sourced plan rows; use transaction-local
`app.allow_manual_opponent_delete = 'on'` for intentional manual deletes.
Legacy collection, summary, field analysis, and standout-action deletes skip
rows owned by a compat run. Compat replacements need transaction-local
`app.compat_dispatch = 'on'`. FK cascades still remove these rows.

Dispatch leases store the exact run ID without an engine prefix. Legacy
writers cannot dispatch or relink over an active linked run or a published
compat-owned plan section, and cannot stamp persistence for a compat-owned
section. Community issue dispatches serialize on the same per-organization,
per-type advisory lock as the compat dispatcher and reject a blocking run on
either engine. A completed retired collection with no result rows can only be
rechecked by a legacy writer using `app.allow_retired_collection_recheck = 'on'`.
The retired outcome backfill records terminal PMF statuses without replacing
them with in-flight observations.

Writers may use transaction-local `app.compat_dispatch = 'on'` when they
enforce their own dispatch, persistence or reset checks. Inserts with this GUC
mark the run's dispatch generation as compat. The bypass does not disable the
run outcome triggers or the Pro and Peerly compliance gates. A PMF compliance
resume can move ownership only from the filing's current parked run. An
unlinked filing stays unlinked. Compat passes the exact predecessor in
transaction-local `app.compat_resume_predecessor`. Legacy resumes must resolve
exactly one parked run with a cleared resume schedule and matching params
(except `trigger`), and it must be the run linked to the filing. Agenda
publication is reconciled for both engines, using submission identity for
native runs that carry one. A stale PMF link cannot attach to an upload already
published by its current native run. A new submission or a replacement run can
clear publication; an initial attachment or FK unlink alone preserves it.

Before a later migration drops `experiment_run`, remove or narrow the runtime
compatibility guards, ownership triggers, and run lookup helpers that read it. Drop
`ordinance_code_record_source_run_created_at` on `ordinance_code_record`, then
`set_ordinance_source_run_created_at()`; it keeps legacy ordinance writers
compatible and retains the stamp when the run FK is cleared.

The two fixtures run in gp-api CI's `Checks` job, in the `Check runtime
compatibility guards` step: it reuses the `cdc_guard` database that step's
`prisma migrate deploy` fills, runs both files, then fails if any fixture row
survived. `psql` runs with `ON_ERROR_STOP=1`, and an `ASSERT` failure exits
non-zero, so the job fails. Both files end in `ROLLBACK`, so a run leaves the
database untouched. To run them by hand against a disposable migrated database:

```bash
psql -X -v ON_ERROR_STOP=1 \
  -f packages/gp-api/prisma/runtime-compatibility-guards.test.sql \
  -f packages/gp-api/prisma/runtime-compatibility-fences.test.sql
```

Each file opens its own transaction and ends in `ROLLBACK`.

Migration `20261206190400_runtime_compatibility_guard_repair` reasserts the
compatibility columns and guard functions idempotently. A database that applied
an earlier version of the guards (a preview stack, a local clone) is repaired by
the next `prisma migrate deploy` without a manual step.

## Legacy run preservation

The strict deploy runner builds the snapshot only after the exact serving image
has its own strict cutover marker. A release that runs the initial PMF cutover
can deploy the schema but defers the snapshot until a later run sees that image
serving. The marker `2026-12-07-legacy-run-preservation` is written in the same
transaction as the archive and product evidence. The one-time check refuses
active or parked PMF rows; a retry after a successful snapshot is a no-op.

`staff_agent_history.archived_run` keeps the original IDs, parameters, status,
metadata and S3 pointers. It is outside Prisma's public schema and the public
Lakeflow publication, denied to both Databricks roles, and follows organization
deletion. The archive does not own agent work. Existing staff permissions and
S3 reads stay as they are. `legacy-run-preservation.test.sql` in gp-api CI
checks row fidelity, permissions, product projections and organization cascade.

Verify the marker and exact archived/source parity in dev and prod before
switching any reader. Verify archived list, detail, artifact and conversation
lookup through the existing staff scopes before removing the source. Deploy the
reader-free app first, then use a new migration for the table, enum and still
referenced provenance/trigger cleanup. Leave the retained S3 buckets in place.

## Gotchas

- **Migrations are immutable.** Editing a file in `schema/migrations/<timestamp>/` after it's been applied will desync prod from dev. If you need to fix a bad migration, write a new one.
- **Drop a column or table one deploy after the code stops using it.** `prisma migrate deploy` runs when each new task boots (`packages/gp-api/deploy/docker-entrypoint.sh`), and prod keeps the previous deploy's tasks serving until the new ones are healthy, then drains them for 120s (`deploymentMinimumHealthyPercent` and `deregistrationDelay` in `packages/gp-api/deploy/components/service.ts`). So for minutes the old code runs against the new schema. Prisma names every mapped column in its SELECT and in a `create`'s or `update`'s RETURNING, so an old task fails on a dropped column even when nothing reads its value and the table is empty. Ship it in two PRs: first remove every use from the code and the Prisma model with no migration, then, once that is live in prod, the drop migration. The same holds for a rename and for a new NOT NULL column without a default. #3891 and #3893 are the worked example.
- **The additive mirror is its own release too.** A new nullable column and a `DROP NOT NULL` are invisible to the old release, but the _reader_ that depends on them is not: the old release is what serves during the drain, so if it only understands the old shape (a NOT NULL pointer pair, one engine's provenance column) a row the new code writes is one it cannot read. Land the additive schema and the two-shape readers in a compatibility release that changes no behavior, then the writer and its switch
  ([`../../docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md`](../../docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md)).
- **Secrets stay out of Databricks.** The `databricks_federation` role reads every table in `public`, including future ones, except `user.password`, `user.password_reset_token`, `peerly_phone_list.token` and `outreach_email_sender.pending_forward_token_hash`. Those three tables have column-level grants instead, so a new column on either is unreadable until a migration runs `GRANT SELECT (<column>) ON <table> TO databricks_federation`. A migration that adds a secret column (token, hash, key) to any other table must revoke that table, grant its other columns, and add the column to the federation check in `scripts/check-databricks-lakeflow.sql`, which fails CI while the role can read a listed secret column. See `deploy/databricks/federation/README.md`. The `databricks_lakeflow` role (CDC to Databricks) reads every column of `public` on purpose, and the pipeline's `exclude_columns` in gp-terraform-dataplatform is what keeps secrets out of `raw`. A migration that adds a secret column must add it to that `exclude_columns` local and run a full refresh of the table in the same update; `scripts/check-databricks-lakeflow.sql` fails CI on a new column whose name looks like a secret until someone decides. Every table in `public` also needs a primary key; see `deploy/AGENTS.md`, "Postgres objects".
- **`map:` and snake_case** — DB columns are `snake_case`, Prisma fields are `camelCase`, joined by `@map()`. Match the existing style on adjacent fields when adding columns.
- **`Json` columns are an anti-pattern** for known-shape data (Rule 25). Several legacy models (`Campaign.data`, `Campaign.details`) use them — don't replicate that for new models. Prefer proper columns or relations.
- **Don't bypass `npm run generate`.** `prisma generate` alone misses the route-types step (`scripts/generate-route-types.ts`) that the `generate` script also runs.
- `binaryTargets = ["native", "linux-musl-openssl-3.0.x"]` is set so the same `node_modules/.prisma` works in the Alpine Docker image — keep it.
