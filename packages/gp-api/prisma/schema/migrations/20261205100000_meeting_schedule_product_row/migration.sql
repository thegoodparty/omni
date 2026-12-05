-- The meeting schedule becomes product content.
--
-- Until now "the schedule" lived only on the run that found it: gp-api's agent
-- kept it on `agent_run.artifact`, the PMF Engine published it to S3 and left
-- the coordinates on `experiment_run`. The meetings list, the imminence gate
-- and briefing dispatch read it on every request through a double-read of both
-- run tables, so the scheduled content of an office depended on a run row
-- outliving the engine that wrote it. `meeting_schedule` holds the validated
-- artifact itself, one row per office, and every reader takes it from there.
--
-- `source_run_id` deliberately has no foreign key: it names the run for
-- support, and the PMF Engine's run rows will not survive that engine.
--
-- Additive: a new table and one nullable column, both invisible to the release
-- still draining
-- (docs/adr/2026-12-01-agent-migration-schema-lands-a-deploy-ahead.md).

-- CreateTable
CREATE TABLE "meeting_schedule" (
    "id" TEXT NOT NULL,
    "elected_office_id" TEXT NOT NULL,
    "artifact" JSONB NOT NULL,
    "source_run_id" TEXT NOT NULL,
    "source_run_created_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meeting_schedule_elected_office_id_key" ON "meeting_schedule"("elected_office_id");

-- AddForeignKey
ALTER TABLE "meeting_schedule" ADD CONSTRAINT "meeting_schedule_elected_office_id_fkey" FOREIGN KEY ("elected_office_id") REFERENCES "elected_office"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "meeting_briefing" ADD COLUMN "source_run_created_at" TIMESTAMP(3);

-- Backfill the briefing's producing run's start from whichever run table the
-- row names. A row can name both after a revert, so the later one wins, the
-- same way the slot's own ordering compares them. GREATEST ignores nulls and
-- returns null only when both are.
UPDATE "meeting_briefing" mb
SET "source_run_created_at" = GREATEST(er."created_at", ar."created_at")
FROM "meeting_briefing" src
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
WHERE mb."id" = src."id"
  AND GREATEST(er."created_at", ar."created_at") IS NOT NULL;

-- Seed each office's schedule row from its newest completed gp-api schedule
-- run. Only a run whose artifact is on the run row can be copied here: the PMF
-- Engine publishes to S3, which this migration cannot read, so an office whose
-- last schedule ran there is left to the deploy backfill in
-- `src/meetings/deploy/meetingScheduleBackfill.ts`.
-- An office whose newest PMF run is newer than its newest gp-api run is left
-- with no row at all, so the rollout fallback keeps serving the PMF schedule
-- until the backfill copies it; seeding the older native run would hide it.
INSERT INTO "meeting_schedule" (
    "id",
    "elected_office_id",
    "artifact",
    "source_run_id",
    "source_run_created_at",
    "created_at",
    "updated_at"
)
SELECT
    gen_random_uuid()::text,
    eo."id",
    candidate."artifact",
    candidate."run_id",
    candidate."created_at",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "elected_office" eo
CROSS JOIN LATERAL (
    SELECT ar."id" AS "run_id", ar."artifact", ar."created_at"
    FROM "agent_run" ar
    WHERE ar."organization_slug" = eo."organization_slug"
      AND ar."agent_name" = 'meeting_schedule'
      AND ar."status" = 'completed'
      AND ar."artifact" IS NOT NULL
      AND NOT EXISTS (
          SELECT 1 FROM "experiment_run" er
          WHERE er."organization_slug" = eo."organization_slug"
            AND er."experiment_type" = 'meeting_schedule'
            AND er."status" = 'COMPLETED'
            AND er."artifact_bucket" IS NOT NULL
            AND er."artifact_key" IS NOT NULL
            AND er."created_at" > ar."created_at"
      )
    ORDER BY ar."created_at" DESC
    LIMIT 1
) candidate
ON CONFLICT ("elected_office_id") DO NOTHING;
