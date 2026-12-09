-- AlterTable
ALTER TABLE "outreach" ADD COLUMN "card_proposal_key" TEXT;

-- CreateIndex
CREATE INDEX "outreach_card_proposal_key_idx" ON "outreach"("card_proposal_key");
