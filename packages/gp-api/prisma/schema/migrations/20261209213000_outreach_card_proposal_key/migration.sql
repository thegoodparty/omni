-- AlterTable
ALTER TABLE "outreach" ADD COLUMN "card_proposal_key" TEXT;

-- Rows from before this column still name their card.
UPDATE "outreach" SET "card_proposal_key" = "proposal_key" WHERE "proposal_key" IS NOT NULL;

-- CreateIndex
CREATE INDEX "outreach_card_proposal_key_idx" ON "outreach"("card_proposal_key");
