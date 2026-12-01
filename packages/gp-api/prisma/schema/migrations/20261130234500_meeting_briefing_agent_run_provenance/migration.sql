-- meeting_briefing's producing run can now be gp-api's own AgentRun rather
-- than a PMF Engine ExperimentRun. The row keeps its S3 pointer pair and its
-- (elected_office_id, meeting_date) identity; only the provenance column it
-- names changes.

-- AlterTable
ALTER TABLE "meeting_briefing" ALTER COLUMN "experiment_run_id" DROP NOT NULL;
ALTER TABLE "meeting_briefing" ADD COLUMN     "agent_run_id" TEXT;

-- AlterTable
ALTER TABLE "user_agenda_upload" ADD COLUMN     "agent_run_id" TEXT;

-- AlterTable
ALTER TABLE "meeting_resource_location" ADD COLUMN     "agent_run_id" TEXT;

-- CreateIndex
CREATE INDEX "meeting_briefing_agent_run_id_idx" ON "meeting_briefing"("agent_run_id");

-- CreateIndex
CREATE INDEX "user_agenda_upload_agent_run_id_idx" ON "user_agenda_upload"("agent_run_id");

-- AddForeignKey
ALTER TABLE "meeting_briefing" ADD CONSTRAINT "meeting_briefing_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_agenda_upload" ADD CONSTRAINT "user_agenda_upload_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_resource_location" ADD CONSTRAINT "meeting_resource_location_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;
