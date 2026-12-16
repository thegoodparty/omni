-- DropIndex
DROP INDEX "outreach_text_handoff_outreach_id_key";

-- AlterTable
ALTER TABLE "outreach_text_handoff" ADD COLUMN     "send_seq" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE UNIQUE INDEX "outreach_text_handoff_outreach_id_send_seq_key" ON "outreach_text_handoff"("outreach_id", "send_seq");
