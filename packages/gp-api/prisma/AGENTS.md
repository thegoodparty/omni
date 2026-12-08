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

## Legacy run compatibility

The historical backfills preserved tracker coverage, research outcomes, agenda
publication, and briefing and ordinance run timestamps on product rows. The
opposition backfill recovered roster counts from current or archived inputs and
matched generated opponents against valid artifacts. Ambiguous rows stayed
unmarked.

The schema still enforces run ownership and protects manual opponents. Current
writers set generated provenance explicitly. Intentional manual deletes use
`app.allow_manual_opponent_delete`; writers using `app.compat_dispatch`
must enforce their own dispatch, persistence, or reset checks. Set either
transaction-locally. Neither bypasses the outcome triggers or the Pro and
Peerly compliance gates. FK cascades can still remove protected rows.

Agenda publication retains its evidence if a run FK is cleared. The publication
check uses the submission ID when present; a new submission or replacement run
can clear publication, but a stale archive link cannot override a current
publication.

The four historical `experiment_run_id` fields are provenance, not foreign
keys. The native relations are unchanged. Native write guards read `agent_run`
and product evidence: the filing's matching `tcr_compliance_legacy_agentic_run`
for ownership ordering, the campaign's saved tracker coverage, and stored
briefing and ordinance publication stamps. Terminal superseded PMF runs do not
block native dispatch. The ordinance trigger stamps native link changes only.

Strategy publication and race-opponent delete fences also consult
`legacy_run_guard.protected_owner`. It preserves only the compatibility IDs
bound to those product rows at cutover and their organization, for cascade.
It is outside the public publication and inaccessible to Databricks. The
preservation function and the legacy-only compliance owner trigger still rely
on `experiment_run`; the source table and status enum remain in place.

The compatibility and archive fixtures run in gp-api CI's `Checks` job, in the
`Check runtime compatibility guards and legacy run preservation` step. It reuses
the migrated `cdc_guard` database and checks that no fixture organizations
remain. The fence fixture also runs `legacy-run-detachment.test.sql`. To run
them against a disposable migrated database:

```bash
psql -X -v ON_ERROR_STOP=1 \
  -f packages/gp-api/prisma/runtime-compatibility-guards.test.sql \
  -f packages/gp-api/prisma/runtime-compatibility-fences.test.sql \
  -f packages/gp-api/prisma/legacy-run-preservation.test.sql
```

Each file opens its own transaction and ends in `ROLLBACK`.

`src/prisma/legacy-run-protected-owner.test.ts` runs in gp-api's Vitest suite.
It seeds a disposable clone and executes the detachment migration's actual
backfill `INSERT`, checking the exact run IDs and organizations projected from
both strategy columns and all four race-opponent tables.

The detachment migration acquires its table locks before DDL. The `organization`
lock blocks writers and row-locking reads, but allows ordinary `SELECT`s. If a
`NOWAIT` lock fails, it releases the whole batch and backs off 100 ms before
retrying. After 250 failed attempts (~25 seconds) it aborts with `55P03`; any
other lock wait has a one-second `lock_timeout` per lock. If Prisma records a
failed migration, clear the blocker and resolve it as rolled back before
redeploying.

The two-session check runs and commits the migration SQL directly. Use separate
throwaway loopback databases migrated through
`20261207170000_add_ordinance_code_toc`, not the app database:

```bash
node packages/gp-api/prisma/legacy-run-detachment-locks.test.mjs "$FINALIZE_DB_URL" finalize
node packages/gp-api/prisma/legacy-run-detachment-locks.test.mjs "$BRIEFING_DB_URL" briefing
node packages/gp-api/prisma/legacy-run-detachment-locks.test.mjs "$ORG_LOCK_DB_URL" organization
```

Migration `20261206190400_runtime_compatibility_guard_repair` reasserts the
compatibility columns and guard functions idempotently.

## Legacy run preservation

The snapshot's `2026-12-07-legacy-run-preservation` marker is written in the
same transaction as the archive and product evidence. The snapshot function
refuses queued, running or parked PMF rows before the first copy. A repeat after
success is a no-op.

`staff_agent_history.archived_run` keeps the original IDs, parameters, status,
metadata and S3 pointers. It is outside Prisma's public schema and the public
Lakeflow publication, denied to both Databricks roles, and follows organization
deletion. The archive does not own agent work. Existing staff permissions and
S3 reads stay as they are. `legacy-run-preservation.test.sql` in gp-api CI
checks row fidelity, active-run refusal, idempotence, permissions, product
projections and organization cascade.

The staff list, detail, artifact and transcript lookups and 10DLC reports now
read the private archive alongside native runs. Product gates use only the
bounded projections. Before applying the detachment migration, verify that
both environments serve native-only writers and the archive readers with the
old deploy hook absent. Verify the preservation marker, archive/source parity,
product evidence, and that no PMF work is active. The marker-aware ordinance
reader and TOC backfill work with bare IDs: neither requires the legacy FK,
and both still compare the exact source. Do not release pre-native images.

Before a separate source-table drop, reconcile external Airbyte, Lakeflow,
federation, and Databricks/dbt reporting dependencies. Keep the private archive
unavailable to those consumers and leave the retained S3 buckets in place.

## Gotchas

- **Migrations are immutable.** Editing a file in `schema/migrations/<timestamp>/` after it's been applied will desync prod from dev. If you need to fix a bad migration, write a new one.
- **Drop a column or table one deploy after the code stops using it.** `prisma migrate deploy` runs when each new task boots (`packages/gp-api/deploy/docker-entrypoint.sh`), and prod keeps the previous deploy's tasks serving until the new ones are healthy, then drains them for 120s (`deploymentMinimumHealthyPercent` and `deregistrationDelay` in `packages/gp-api/deploy/components/service.ts`). So for minutes the old code runs against the new schema. Prisma names every mapped column in its SELECT and in a `create`'s or `update`'s RETURNING, so an old task fails on a dropped column even when nothing reads its value and the table is empty. Ship it in two PRs: first remove every use from the code and the Prisma model with no migration, then, once that is live in prod, the drop migration. The same holds for a rename and for a new NOT NULL column without a default. #3891 and #3893 are the worked example.
- **The additive mirror is its own release too.** A new nullable column and a `DROP NOT NULL` are invisible to the old release, but the _reader_ that depends on them is not: the old release is what serves during the drain, so if it only understands the old shape (a required pointer pair, a prior provenance column) it may be unable to read what new writers persist. Land additive schema and readers that accept both shapes before changing the writer
  ([deploy-order decision](../../../docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md)).
- **Secrets stay out of Databricks.** The `databricks_federation` role reads every table in `public`, including future ones, except `user.password`, `user.password_reset_token`, `peerly_phone_list.token` and `outreach_email_sender.pending_forward_token_hash`. Those three tables have column-level grants instead, so a new column on either is unreadable until a migration runs `GRANT SELECT (<column>) ON <table> TO databricks_federation`. A migration that adds a secret column (token, hash, key) to any other table must revoke that table, grant its other columns, and add the column to the federation check in `scripts/check-databricks-lakeflow.sql`, which fails CI while the role can read a listed secret column. See `deploy/databricks/federation/README.md`. The `databricks_lakeflow` role (CDC to Databricks) reads every column of `public` on purpose, and the pipeline's `exclude_columns` in gp-terraform-dataplatform is what keeps secrets out of `raw`. A migration that adds a secret column must add it to that `exclude_columns` local and run a full refresh of the table in the same update; `scripts/check-databricks-lakeflow.sql` fails CI on a new column whose name looks like a secret until someone decides. Every table in `public` also needs a primary key; see `deploy/AGENTS.md`, "Postgres objects".
- **`map:` and snake_case** — DB columns are `snake_case`, Prisma fields are `camelCase`, joined by `@map()`. Match the existing style on adjacent fields when adding columns.
- **`Json` columns are an anti-pattern** for known-shape data (Rule 25). Several legacy models (`Campaign.data`, `Campaign.details`) use them — don't replicate that for new models. Prefer proper columns or relations.
- **Don't bypass `npm run generate`.** `prisma generate` alone misses the route-types step (`scripts/generate-route-types.ts`) that the `generate` script also runs.
- `binaryTargets = ["native", "linux-musl-openssl-3.0.x"]` is set so the same `node_modules/.prisma` works in the Alpine Docker image — keep it.
