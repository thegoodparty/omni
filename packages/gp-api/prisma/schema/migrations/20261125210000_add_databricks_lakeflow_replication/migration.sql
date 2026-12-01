-- Postgres side of the Databricks Lakeflow Connect CDC pipeline that copies
-- gp-api's public schema into Databricks (see deploy/AGENTS.md, "Postgres
-- objects"). It creates the replication role, its read grants, and the
-- publication the pipeline reads. Logical replication can be off where this
-- runs (local, CI, previews); none of it needs wal_level = logical. It makes
-- no replication slot.
--
-- Secret columns are not handled here. The publication covers the whole schema
-- and the role reads every column; the pipeline's exclude_columns keeps the
-- secret columns out of Databricks. See deploy/AGENTS.md, "Databricks CDC".

-- Roles are cluster-wide, and the shared preview cluster runs this migration
-- once per PR database, sometimes concurrently. Each guardrail is changed only
-- when it differs, because two sessions altering the same role at once fail
-- with "tuple concurrently updated". An existing role keeps its LOGIN and
-- password: dev's was made by hand, and a DB admin sets both on new ones.
DO $$
BEGIN
  BEGIN
    CREATE ROLE databricks_lakeflow NOLOGIN NOREPLICATION;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL;
  END;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'databricks_lakeflow' AND rolconnlimit = 10
  ) THEN
    ALTER ROLE databricks_lakeflow CONNECTION LIMIT 10;
  END IF;
  -- rds_replication exists on RDS and Aurora only. It is what lets the role
  -- open a replication connection there.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_replication') THEN
    BEGIN
      GRANT rds_replication TO databricks_lakeflow;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      NULL;
    END;
  END IF;
  EXECUTE format(
    'GRANT CONNECT ON DATABASE %I TO databricks_lakeflow',
    current_database()
  );
END
$$;

GRANT USAGE ON SCHEMA public TO databricks_lakeflow;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO databricks_lakeflow;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO databricks_lakeflow;

-- A schema publication covers every table in public, now and later, so no
-- trigger or sync function keeps it complete and no migration has to touch it
-- when a table is added. publish_via_partition_root publishes a partitioned
-- table once, through its root.
--
-- Dev carries a hand-made publication of the same name that publishes every
-- table in the database, pgboss included. It cannot take column lists or a
-- schema list, so it is replaced. Dropping a publication that a slot is
-- streaming would silently break the pipeline, so refuse while a slot exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_publication p
    JOIN pg_publication_namespace pn ON pn.pnpubid = p.oid
    JOIN pg_namespace n ON n.oid = pn.pnnspid
    WHERE p.pubname = 'databricks_lakeflow'
      AND n.nspname = 'public'
      AND NOT p.puballtables
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_publication WHERE pubname = 'databricks_lakeflow'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_replication_slots WHERE database = current_database()
    ) THEN
      RAISE EXCEPTION
        'publication databricks_lakeflow is not a schema publication on public and a replication slot exists; drop the slot before this migration can replace the publication';
    END IF;
    -- IF EXISTS because two preview databases of the same cluster migrate
    -- concurrently, and the existence check above can go stale in between.
    DROP PUBLICATION IF EXISTS databricks_lakeflow;
  END IF;

  BEGIN
    CREATE PUBLICATION databricks_lakeflow
      FOR TABLES IN SCHEMA public
      WITH (publish_via_partition_root = true);
  EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL;
  END;
END
$$;
