-- AlterTable
ALTER TABLE "managed_civic_panel" ADD COLUMN     "invite_edited_at" TIMESTAMP(3),
ADD COLUMN     "invite_edited_by_user_id" INTEGER;

-- AlterTable
ALTER TABLE "outreach" ADD COLUMN     "managed_civic_panel_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "outreach_managed_civic_panel_id_key" ON "outreach"("managed_civic_panel_id");

-- AddForeignKey
ALTER TABLE "managed_civic_panel" ADD CONSTRAINT "managed_civic_panel_invite_edited_by_user_id_fkey" FOREIGN KEY ("invite_edited_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outreach" ADD CONSTRAINT "outreach_managed_civic_panel_id_fkey" FOREIGN KEY ("managed_civic_panel_id") REFERENCES "managed_civic_panel"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every panel approved before this one outreach row existed gets it now, so
-- the official sees the panel in their outreach history as it runs.
INSERT INTO "outreach" (
  "outreach_type",
  "status",
  "campaignId",
  "organization_slug",
  "name",
  "message",
  "asks_to_join_civic_panel",
  "offers_civic_panel_leave",
  "managed_civic_panel_id",
  "createdAt",
  "updatedAt"
)
SELECT
  'text',
  'pending',
  NULL,
  "organization_slug",
  'Civic panel invite',
  "invite_message",
  true,
  false,
  "id",
  "approved_at",
  CURRENT_TIMESTAMP
FROM "managed_civic_panel"
ON CONFLICT ("managed_civic_panel_id") DO NOTHING;
