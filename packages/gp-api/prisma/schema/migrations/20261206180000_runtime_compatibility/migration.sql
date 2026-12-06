ALTER TABLE "campaign_strategy"
    ADD COLUMN IF NOT EXISTS "opposition_candidate_count" INTEGER,
    ADD COLUMN IF NOT EXISTS "opposition_provenance_persisted_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "opposition_regeneration_claimed_at" TIMESTAMP(3);

ALTER TABLE "campaign_strategy_opponent"
    ADD COLUMN IF NOT EXISTS "generated" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "campaign"
    ADD COLUMN IF NOT EXISTS "legacy_tracker_run_created_at" TIMESTAMP(3);

ALTER TABLE "user_agenda_upload"
    ADD COLUMN IF NOT EXISTS "published_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "published_meeting_date" DATE;

ALTER TABLE "ordinance_code_record"
    ADD COLUMN IF NOT EXISTS "source_run_created_at" TIMESTAMP(3);

DO $$
BEGIN
    CREATE TYPE "RaceOpponentRetiredStatus" AS ENUM ('completed', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END;
$$;

CREATE TABLE IF NOT EXISTS "race_opponent_retired_outcome" (
    "campaign_id" INTEGER NOT NULL,
    "discovery_run_id" TEXT,
    "discovery_status" "RaceOpponentRetiredStatus",
    "collection_started_at" TIMESTAMP(3),
    "collection_status" "RaceOpponentRetiredStatus",
    CONSTRAINT "race_opponent_retired_outcome_pkey" PRIMARY KEY ("campaign_id"),
    CONSTRAINT "race_opponent_retired_outcome_campaign_id_fkey"
        FOREIGN KEY ("campaign_id") REFERENCES "campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Old writers do not carry this timestamp, and an FK's SET NULL must not erase it.
-- Drop the trigger and function before dropping experiment_run.
CREATE OR REPLACE FUNCTION "set_ordinance_source_run_created_at"() RETURNS trigger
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

CREATE OR REPLACE TRIGGER "ordinance_code_record_source_run_created_at"
BEFORE INSERT OR UPDATE OF "agent_run_id", "experiment_run_id" ON "ordinance_code_record"
FOR EACH ROW EXECUTE FUNCTION "set_ordinance_source_run_created_at"();
