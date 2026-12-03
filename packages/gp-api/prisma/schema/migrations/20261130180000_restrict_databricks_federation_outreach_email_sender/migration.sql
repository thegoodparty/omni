-- outreach_email_sender.pending_forward_token_hash is a secret, but the table
-- was created after the databricks_federation role
-- (20261026120000_add_databricks_federation_role), so the role got plain
-- SELECT on it through default privileges. Give it a column-level grant of
-- every other column instead, the same way that migration handles "user" and
-- peerly_phone_list. A column added to this table later stays unreadable to
-- the role until a migration grants it.
DO $$
DECLARE
  readable text;
BEGIN
  REVOKE SELECT ON TABLE public.outreach_email_sender FROM databricks_federation;
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position)
  INTO readable
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'outreach_email_sender'
    AND column_name <> 'pending_forward_token_hash';
  EXECUTE format(
    'GRANT SELECT (%s) ON TABLE public.outreach_email_sender TO databricks_federation',
    readable
  );
END
$$;
