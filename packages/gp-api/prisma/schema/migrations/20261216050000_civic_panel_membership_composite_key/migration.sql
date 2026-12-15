-- The panel membership is keyed on the panel and the resident, not a surrogate
-- id. 20261216030000 was edited to create the table that way, but a PR preview
-- database (and any database that applied its earlier shape) already has the
-- table with an `id` primary key and a separate unique index, so Prisma never
-- re-runs the CREATE TABLE there. This aligns such a database; on a fresh one
-- the table has no `id` column and this is a no-op.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'civic_panel_membership'
      AND column_name = 'id'
  ) THEN
    ALTER TABLE "civic_panel_membership"
      DROP CONSTRAINT IF EXISTS "civic_panel_membership_pkey";
    ALTER TABLE "civic_panel_membership" DROP COLUMN "id";
    ALTER TABLE "civic_panel_membership"
      DROP CONSTRAINT IF EXISTS "civic_panel_membership_civic_panel_id_user_id_key";
    DROP INDEX IF EXISTS "civic_panel_membership_civic_panel_id_user_id_key";
    ALTER TABLE "civic_panel_membership"
      ADD CONSTRAINT "civic_panel_membership_pkey"
      PRIMARY KEY ("civic_panel_id", "user_id");
  END IF;
END $$;
