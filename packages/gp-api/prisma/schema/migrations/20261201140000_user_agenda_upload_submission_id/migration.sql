-- A user-supplied agenda is bound to a submission, not to its slot row.
--
-- The row is upserted on (elected_office_id, meeting_date), so a new document
-- for the same slot rewrites the same row and the run that read the previous
-- document has nothing of its own left to match on. `submission_id` is minted
-- once per finalize and never reused, so "is this artifact still about the
-- document the official meant?" is a comparison that survives that rewrite.

-- AlterTable
ALTER TABLE "user_agenda_upload" ADD COLUMN     "submission_id" TEXT;

-- CreateIndex
CREATE INDEX "user_agenda_upload_submission_id_idx" ON "user_agenda_upload"("submission_id");
