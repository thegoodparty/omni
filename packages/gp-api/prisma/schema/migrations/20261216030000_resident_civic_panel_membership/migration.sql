-- A resident belongs to an office's civic panel, not to the organization.
--
-- `OrganizationMembership.role = 'resident'` put a panel member on the org's
-- team key, which meant every org surface had to special-case them. The panel
-- (`managed_civic_panel`) is the real membership anchor: when a panel later
-- spans several organizations, nothing about the resident changes.
--
-- This moves every existing resident row onto that office's panel row, carrying
-- its `consent_version` / `consent_accepted_at` unchanged, then drops the role
-- and the consent columns from `organization_membership`.
--
-- A resident row can only exist where the office had a `managed_civic_panel`
-- (the join route requires it). If one is ever found without a panel, the
-- migration aborts rather than silently dropping the resident: the whole file
-- runs in one transaction, so nothing is lost and an operator has to resolve it.

BEGIN;

CREATE TABLE "civic_panel_membership" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "civic_panel_id" TEXT NOT NULL,
    "user_id" INTEGER NOT NULL,
    "consent_version" TEXT,
    "consent_accepted_at" TIMESTAMP(3),

    CONSTRAINT "civic_panel_membership_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "civic_panel_membership_civic_panel_id_user_id_key" ON "civic_panel_membership"("civic_panel_id", "user_id");
CREATE INDEX "civic_panel_membership_user_id_idx" ON "civic_panel_membership"("user_id");

ALTER TABLE "civic_panel_membership" ADD CONSTRAINT "civic_panel_membership_civic_panel_id_fkey" FOREIGN KEY ("civic_panel_id") REFERENCES "managed_civic_panel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "civic_panel_membership" ADD CONSTRAINT "civic_panel_membership_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A resident row with no panel to carry it to would be lost by the move below.
-- Stop instead, so it can be investigated before anyone runs this.
DO $$
DECLARE
  orphaned INTEGER;
BEGIN
  SELECT count(*)
  INTO orphaned
  FROM "organization_membership" AS membership
  WHERE membership."role"::text = 'resident'
    AND NOT EXISTS (
      SELECT 1
      FROM "managed_civic_panel" AS panel
      WHERE panel."organization_slug" = membership."organization_slug"
    );

  IF orphaned > 0 THEN
    RAISE EXCEPTION 'Found % resident organization_membership row(s) whose organization has no managed_civic_panel. Resolve them before this migration can move residents onto panels.', orphaned;
  END IF;
END $$;

INSERT INTO "civic_panel_membership" (
  "id",
  "created_at",
  "updated_at",
  "civic_panel_id",
  "user_id",
  "consent_version",
  "consent_accepted_at"
)
SELECT
  gen_random_uuid()::text,
  membership."created_at",
  membership."updated_at",
  panel."id",
  membership."user_id",
  membership."consent_version",
  membership."consent_accepted_at"
FROM "organization_membership" AS membership
JOIN "managed_civic_panel" AS panel
  ON panel."organization_slug" = membership."organization_slug"
WHERE membership."role"::text = 'resident';

DELETE FROM "organization_membership"
WHERE "role"::text = 'resident';

ALTER TABLE "organization_membership"
DROP COLUMN "consent_version",
DROP COLUMN "consent_accepted_at";

CREATE TYPE "OrganizationRole_new" AS ENUM ('owner', 'campaignAdmin', 'volunteer');
ALTER TABLE "organization_membership" ALTER COLUMN "role" TYPE "OrganizationRole_new" USING ("role"::text::"OrganizationRole_new");
ALTER TYPE "OrganizationRole" RENAME TO "OrganizationRole_old";
ALTER TYPE "OrganizationRole_new" RENAME TO "OrganizationRole";
DROP TYPE "public"."OrganizationRole_old";

COMMIT;
