BEGIN;

CREATE TYPE "RaceOpponentRetiredStatus" AS ENUM ('completed', 'failed');

CREATE TABLE "race_opponent_retired_outcome" (
    "campaign_id" INTEGER NOT NULL,
    "discovery_run_id" TEXT,
    "discovery_status" "RaceOpponentRetiredStatus",
    "collection_started_at" TIMESTAMP(3),
    "collection_status" "RaceOpponentRetiredStatus",
    CONSTRAINT "race_opponent_retired_outcome_pkey" PRIMARY KEY ("campaign_id"),
    CONSTRAINT "race_opponent_retired_outcome_campaign_id_fkey"
        FOREIGN KEY ("campaign_id") REFERENCES "campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- An empty collection has no result rows to serve as completion evidence.
-- Unfinished PMF work cannot resume, so it is retryable like a failure.
INSERT INTO "race_opponent_retired_outcome" (
    "campaign_id", "discovery_run_id", "discovery_status",
    "collection_started_at", "collection_status"
)
SELECT c."id", discovery."run_id",
    CASE
        WHEN discovery."run_id" IS NULL THEN NULL
        WHEN discovery."status" = 'COMPLETED'
            AND cs."opposition_persisted_at" IS NOT NULL THEN 'completed'
        ELSE 'failed'
    END::"RaceOpponentRetiredStatus",
    collection."created_at",
    CASE
        WHEN collection."run_id" IS NULL THEN NULL
        WHEN collection."status" = 'COMPLETED' THEN 'completed'
        ELSE 'failed'
    END::"RaceOpponentRetiredStatus"
FROM "campaign" c
LEFT JOIN "campaign_strategy" cs ON cs."campaign_id" = c."id"
LEFT JOIN "experiment_run" discovery
    ON discovery."run_id" = cs."opposition_run_id"
    AND discovery."organization_slug" = c."organization_slug"
    AND discovery."experiment_type" = 'opposition_research'
LEFT JOIN LATERAL (
    SELECT er."run_id", er."status", er."created_at"
    FROM "experiment_run" er
    WHERE er."organization_slug" = c."organization_slug"
      AND er."experiment_type" = 'race_opponent_collection'
    ORDER BY er."created_at" DESC, er."run_id" DESC
    LIMIT 1
) collection ON true
WHERE discovery."run_id" IS NOT NULL OR collection."run_id" IS NOT NULL;

-- Old workers still update provenance without writing its timestamp.
-- Drop this trigger and function before dropping experiment_run.
CREATE FUNCTION "set_ordinance_source_run_created_at"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."agent_run_id" IS NULL AND NEW."experiment_run_id" IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF (NEW."agent_run_id" IS NULL OR NEW."agent_run_id" IS NOT DISTINCT FROM OLD."agent_run_id")
            AND (NEW."experiment_run_id" IS NULL OR NEW."experiment_run_id" IS NOT DISTINCT FROM OLD."experiment_run_id") THEN
            RETURN NEW;
        END IF;
    END IF;

    NEW."source_run_created_at" := GREATEST(
        (SELECT ar."created_at" FROM "agent_run" ar WHERE ar."id" = NEW."agent_run_id"),
        (SELECT er."created_at" FROM "experiment_run" er WHERE er."run_id" = NEW."experiment_run_id")
    );
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ordinance_code_record_source_run_created_at"
BEFORE INSERT OR UPDATE OF "agent_run_id", "experiment_run_id" ON "ordinance_code_record"
FOR EACH ROW EXECUTE FUNCTION "set_ordinance_source_run_created_at"();

-- Close the window between the first backfill and installing the trigger.
UPDATE "ordinance_code_record" ocr
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "ordinance_code_record" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE ocr."id" = src."id"
  AND (ar."id" IS NOT NULL OR er."run_id" IS NOT NULL)
  AND ocr."source_run_created_at" IS DISTINCT FROM GREATEST(ar."created_at", er."created_at");

COMMIT;
