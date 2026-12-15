-- A resident belongs to an office's civic panel, not to the organization.
--
-- `OrganizationMembership.role = 'resident'` put a panel member on the org's
-- team key, which meant every org surface had to special-case them. The panel
-- (`managed_civic_panel`) is the real membership anchor: when a panel later
-- spans several organizations, nothing about the resident changes.
--
-- Expand step only: create the panel membership table and backfill every
-- existing resident row onto its office's panel, carrying its consent. The old
-- `resident` rows, the old consent columns and the old enum value stay in
-- `organization_membership` until the contract migration in a later release,
-- once this backfill is live — the old tasks still serving during the roll-out
-- read every mapped column and write `role='resident'` on join, so a DELETE,
-- column drop or enum rebuild here would break them for the length of the
-- drain. The contract step re-runs this backfill so rows written during the
-- drain are copied before the old shape goes away.
--
-- A resident row with no `managed_civic_panel` on its organization cannot be
-- mapped. The JOIN leaves it untouched rather than aborting: this runs at
-- container boot, so a single orphan would crash-loop every task and block all
-- later `migrate deploy`s. The contract migration can audit any such rows.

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
WHERE membership."role"::text = 'resident'
ON CONFLICT ("civic_panel_id", "user_id") DO NOTHING;
