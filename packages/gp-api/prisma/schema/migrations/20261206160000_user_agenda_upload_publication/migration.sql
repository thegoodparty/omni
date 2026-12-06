ALTER TABLE "user_agenda_upload"
  ADD COLUMN "published_at" TIMESTAMP(3),
  ADD COLUMN "published_meeting_date" DATE;

-- The producing run can publish the briefing under a different meeting date.
UPDATE "user_agenda_upload" AS upload
SET "published_at" = briefing."updated_at",
    "published_meeting_date" = briefing."meeting_date"
FROM (
  SELECT DISTINCT ON ("elected_office_id", "experiment_run_id")
    "elected_office_id", "experiment_run_id", "updated_at", "meeting_date"
  FROM "meeting_briefing"
  WHERE "experiment_run_id" IS NOT NULL AND "agent_run_id" IS NULL
  ORDER BY "elected_office_id", "experiment_run_id", "updated_at" DESC,
           "meeting_date" DESC
) AS briefing
WHERE upload."elected_office_id" = briefing."elected_office_id"
  AND upload."experiment_run_id" = briefing."experiment_run_id"
  AND upload."agent_run_id" IS NULL;
