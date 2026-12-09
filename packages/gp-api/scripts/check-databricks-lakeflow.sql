-- Guards for the Databricks Lakeflow CDC publication. Run after the migrations
-- have been applied, which creates the role, the grants and the publication:
--
--   psql -v ON_ERROR_STOP=1 -f scripts/check-databricks-lakeflow.sql
--
-- Every failing check raises an exception, so psql stops on the first one and
-- prints its message. The background is deploy/AGENTS.md, "Postgres objects".

-- A published table with no replica identity rejects UPDATE and DELETE, so
-- gp-api would start failing writes as soon as the slot exists. Checked for
-- every regular table in public, partitions excluded because their root
-- carries the identity.
DO $$
DECLARE
  offending text;
BEGIN
  SELECT string_agg(format('public.%I', c.relname), ', ' ORDER BY c.relname)
  INTO offending
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND NOT c.relispartition
    AND NOT EXISTS (
      SELECT 1 FROM pg_constraint k
      WHERE k.conrelid = c.oid AND k.contype = 'p'
    );

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'No primary key on: %. The CDC publication publishes UPDATE and DELETE, and Postgres rejects them on a table with no replica identity. Add a primary key.',
      offending;
  END IF;
END
$$;

-- The pipeline reads the publication, not the tables, so a missing table or a
-- publication that publishes everything would quietly do the wrong thing:
-- pgboss's tables would reach Databricks under a FOR ALL TABLES publication.
DO $do$
DECLARE
  shape record;
  offending text;
BEGIN
  SELECT
    EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'databricks_lakeflow')
      AS present,
    EXISTS (
      SELECT 1
      FROM pg_publication p
      JOIN pg_publication_namespace pn ON pn.pnpubid = p.oid
      JOIN pg_namespace n ON n.oid = pn.pnnspid
      WHERE p.pubname = 'databricks_lakeflow'
        AND n.nspname = 'public'
        AND NOT p.puballtables
    ) AS is_public_schema
  INTO shape;

  IF NOT shape.present THEN
    RAISE EXCEPTION
      'Publication databricks_lakeflow does not exist. The add_databricks_lakeflow_replication migration creates it.';
  END IF;

  IF NOT shape.is_public_schema THEN
    RAISE EXCEPTION
      'Publication databricks_lakeflow is not FOR TABLES IN SCHEMA public. The pipeline expects the whole public schema and nothing else.';
  END IF;

  SELECT string_agg(format('public.%I', c.relname), ', ' ORDER BY c.relname)
  INTO offending
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND NOT c.relispartition
    AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables p
      WHERE p.pubname = 'databricks_lakeflow'
        AND p.schemaname = 'public'
        AND p.tablename = c.relname
    );

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'Publication databricks_lakeflow is missing: %. A FOR TABLES IN SCHEMA public publication covers every table by itself, so this means the publication is not the one the migration creates.',
      offending;
  END IF;

  SELECT string_agg(DISTINCT format('%I.%I', p.schemaname, p.tablename), ', ')
  INTO offending
  FROM pg_publication_tables p
  WHERE p.pubname = 'databricks_lakeflow'
    AND p.schemaname <> 'public';

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'Publication databricks_lakeflow publishes outside public: %. Only public belongs in it.',
      offending;
  END IF;
END
$do$;

-- Names only, never values. Secret columns stay out of Databricks through the
-- pipeline's exclude_columns in gp-terraform-dataplatform and nothing on the
-- Postgres side, so a column added here can leak into raw.gp_api unless
-- someone adds it there too. This check cannot see Terraform, so it flags the
-- likely cases and asks for a decision.
--
-- The allow list holds the four columns the pipeline excludes, the LLM token
-- counts and the boolean flag whose names match but which hold no secret.
DO $$
DECLARE
  offending text;
BEGIN
  WITH excluded(table_name, column_name) AS (
    VALUES
      ('user', 'password'),
      ('user', 'password_reset_token'),
      ('peerly_phone_list', 'token'),
      ('outreach_email_sender', 'pending_forward_token_hash')
  ),
  reviewed(table_name, column_name, reason) AS (
    VALUES
      ('agent_message', 'cache_read_tokens', 'LLM token count'),
      ('agent_message', 'cache_write_tokens', 'LLM token count'),
      ('agent_message', 'input_tokens', 'LLM token count'),
      ('agent_message', 'output_tokens', 'LLM token count'),
      ('outreach_review', 'input_tokens', 'LLM token count'),
      ('outreach_review', 'output_tokens', 'LLM token count'),
      ('ordinance', 'flow_input_tokens', 'LLM token count'),
      ('ordinance', 'flow_output_tokens', 'LLM token count'),
      ('ordinance', 'loop_input_tokens', 'LLM token count'),
      ('ordinance', 'loop_output_tokens', 'LLM token count'),
      ('ordinance', 'qc_input_tokens', 'LLM token count'),
      ('ordinance', 'qc_output_tokens', 'LLM token count'),
      ('ordinance_quality_iteration', 'tokens', 'LLM token count'),
      ('user', 'has_password', 'boolean flag, not the hash')
  )
  SELECT string_agg(format('public.%I.%I', c.table_name, c.column_name), ', ' ORDER BY c.table_name, c.column_name)
  INTO offending
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.column_name ~* '(password|token|secret|api_?key|credential|private|ssn)'
    AND NOT EXISTS (
      SELECT 1 FROM excluded e
      WHERE e.table_name = c.table_name AND e.column_name = c.column_name
    )
    AND NOT EXISTS (
      SELECT 1 FROM reviewed r
      WHERE r.table_name = c.table_name AND r.column_name = c.column_name
    );

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'Columns named like a secret, not yet decided: %. If the column holds a secret, add it to the exclude_columns local in gp-terraform-dataplatform and run a full refresh of that table in the same update. If it does not, add it to the reviewed list in scripts/check-databricks-lakeflow.sql with the reason.',
      offending;
  END IF;
END
$$;

-- The federation role (deploy/databricks/federation/README.md) keeps secrets
-- out on the Postgres side, through column-level grants. Its known secret
-- columns must stay unreadable to it; a migration that adds a secret column
-- adds it here and gives the federation role a column-level grant of the
-- table's other columns.
DO $$
DECLARE
  offending text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'databricks_federation'
  ) THEN
    RAISE EXCEPTION 'Role databricks_federation is missing';
  END IF;

  SELECT string_agg(format('public.%I.%I', s.table_name, s.column_name), ', ' ORDER BY s.table_name, s.column_name)
  INTO offending
  FROM (
    VALUES
      ('user', 'password'),
      ('user', 'password_reset_token'),
      ('peerly_phone_list', 'token'),
      ('outreach_email_sender', 'pending_forward_token_hash')
  ) AS s(table_name, column_name)
  WHERE has_column_privilege(
    'databricks_federation',
    format('public.%I', s.table_name),
    s.column_name,
    'SELECT'
  );

  IF offending IS NOT NULL THEN
    RAISE EXCEPTION
      'databricks_federation can read secret columns: %. Revoke SELECT on the table and grant its other columns, as migration 20261026120000_add_databricks_federation_role does.',
      offending;
  END IF;
END
$$;
