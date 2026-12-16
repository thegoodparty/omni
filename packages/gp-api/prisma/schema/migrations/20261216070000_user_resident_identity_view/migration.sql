-- The one readable surface of `user` for Databricks Lakehouse Federation, and
-- why it is a view rather than a column-level grant on the table: the
-- PostgreSQL federation connector cannot load a table the federation role only
-- holds column-level SELECT on — it resolves the table's schema across every
-- column and the load fails (`[FAILED_JDBC.LOAD_TABLE] Failed JDBC ... Load
-- the table public.user`) before any column pruning reaches Postgres. Verified
-- 2026-12-16 against gp_api_dev_catalog: selecting only granted columns of
-- `user` (and of outreach_email_sender / peerly_phone_list) still failed, so
-- `GRANT SELECT (resident_person_id)` would not have made it readable.
--
-- A view carries its own table-level grant, exposes only the columns named
-- here, and runs as its owner, so the federation role never needs the base
-- table's secrets. The columns are the resident-layer join's needs: the
-- resident identity, the account's name and email, and the phone. The base
-- table keeps its column-level grant, and secrets stay out.
--
-- Deploy ordering: this migration must be applied in an environment (dev,
-- prod) before PEOPLE_DBX_RESIDENT_LAYER is turned on there, because the
-- joined people read names this view and a missing view/view column fails
-- every read with the layer on.
CREATE VIEW "public"."user_resident_identity" AS
SELECT
  "id",
  "resident_person_id",
  "first_name",
  "last_name",
  "email",
  "phone"
FROM "public"."user";

GRANT SELECT ON TABLE "public"."user_resident_identity" TO databricks_federation;
