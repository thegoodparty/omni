ALTER TABLE "campaign_strategy" ADD COLUMN "opposition_candidate_count" INTEGER;
ALTER TABLE "campaign_strategy_opponent" ADD COLUMN "generated" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "campaign" ADD COLUMN "legacy_tracker_run_created_at" TIMESTAMP(3);

UPDATE "campaign" campaign
SET "legacy_tracker_run_created_at" = tracker."created_at"
FROM (
  SELECT "organization_slug", MAX("created_at") AS "created_at"
  FROM "experiment_run"
  WHERE "experiment_type" = 'campaign_tracker_tasks'
    AND "status" = 'COMPLETED'
  GROUP BY "organization_slug"
) tracker
WHERE campaign."organization_slug" = tracker."organization_slug";
