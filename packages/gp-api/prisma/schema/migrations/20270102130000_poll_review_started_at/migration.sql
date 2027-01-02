-- AlterTable
ALTER TABLE "outreach" ADD COLUMN "poll_review_started_at" TIMESTAMP(3);

-- Existing awaiting-review polls predate the dedicated stamp; their last
-- update is the closest record of when payment claimed them.
UPDATE "outreach"
SET "poll_review_started_at" = "updatedAt"
WHERE "outreach_type" = 'poll'
  AND "status" = 'pending'
  AND "approved_at" IS NULL
  AND "denied_at" IS NULL;
