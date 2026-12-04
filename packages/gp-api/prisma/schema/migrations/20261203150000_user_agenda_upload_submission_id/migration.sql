-- A user's agenda submission, minted once per finalize and never reused.
--
-- The row is upserted on (office, meeting date), so a re-submission rewrites it
-- underneath a run that has not finished yet; the row alone cannot say which
-- document a run read. Bind a run to the submission instead of to the slot and
-- a superseded run is distinguishable from the run that owns the slot even
-- after the row has been rewritten.
--
-- It is also what survives a shape change: gp-api's engine supersedes a run
-- whose manifest hash changed and starts a successor from the same input, so
-- the successor inherits this id while the row's run-id column names the dead
-- one. A null on an older row means the row predates this column, and such a
-- row still matches a run only by its run id.
--
-- Additive and nullable, so the release that is still draining understands the
-- table
-- (docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md).
ALTER TABLE "user_agenda_upload" ADD COLUMN "submission_id" TEXT;

CREATE INDEX "user_agenda_upload_submission_id_idx" ON "user_agenda_upload"("submission_id");
