-- AlterTable
ALTER TABLE "ordinance_code_record" ADD COLUMN     "agent_run_id" TEXT,
ALTER COLUMN "artifact_bucket" DROP NOT NULL,
ALTER COLUMN "artifact_key" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "ordinance_code_record_agent_run_id_idx" ON "ordinance_code_record"("agent_run_id");

-- AddForeignKey
ALTER TABLE "ordinance_code_record" ADD CONSTRAINT "ordinance_code_record_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;
