-- An earlier cut of 20261216030000_resident_civic_panel_membership dropped
-- the `resident` OrganizationRole value and the organization_membership
-- consent columns. That cut was already applied to this PR's preview
-- database, and the migration is now additive (it only creates
-- civic_panel_membership and backfills it). A fresh database keeps both from
-- the migrations that originally added them (20261210180000 and
-- 20261212190000), so this repair is an idempotent no-op there and restores
-- them on any database that took the destructive cut.

ALTER TYPE "OrganizationRole" ADD VALUE IF NOT EXISTS 'resident';

ALTER TABLE "organization_membership"
  ADD COLUMN IF NOT EXISTS "consent_version" TEXT,
  ADD COLUMN IF NOT EXISTS "consent_accepted_at" TIMESTAMP(3);
