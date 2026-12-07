-- Repair databases that applied an earlier version of the compatibility
-- guards before the column additions were split into their own migration.
-- Every statement is idempotent; on a fresh database the columns and
-- functions already exist and this only reasserts the final definitions.

ALTER TABLE "campaign_strategy_opponent"
    ADD COLUMN IF NOT EXISTS "source_run_id" TEXT;

ALTER TABLE "agent_run"
    ADD COLUMN IF NOT EXISTS "dispatch_generation" TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE "experiment_run"
    ADD COLUMN IF NOT EXISTS "dispatch_generation" TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE "campaign_strategy_opponent" ALTER COLUMN "generated" SET DEFAULT false;

CREATE OR REPLACE FUNCTION "runtime_compat_is_compat_run"(run_id TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "agent_run" ar WHERE ar."id" = $1 AND ar."dispatch_generation" = 'compat'
    ) OR EXISTS (
        SELECT 1 FROM "experiment_run" er WHERE er."run_id" = $1 AND er."dispatch_generation" = 'compat'
    );
$$;

CREATE OR REPLACE FUNCTION "runtime_compat_is_active_run"(run_id TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "agent_run" ar WHERE ar."id" = $1 AND ar."status" IN ('queued', 'running')
    ) OR EXISTS (
        SELECT 1 FROM "experiment_run" er WHERE er."run_id" = $1
          AND er."status" IN ('QUEUED', 'RUNNING', 'AWAITING_RESUME')
    );
$$;

CREATE OR REPLACE FUNCTION "guard_manual_opponent_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- A campaign-wide FK cascade must not leave orphaned opponents.
    IF current_setting('app.allow_manual_opponent_delete', true) IS DISTINCT FROM 'on'
        AND (NOT OLD."generated" OR (OLD."source_run_id" IS NOT NULL
            AND current_setting('app.compat_dispatch', true) IS DISTINCT FROM 'on'))
        AND EXISTS (
            SELECT 1 FROM "campaign_strategy" cs WHERE cs."id" = OLD."campaign_strategy_id"
        ) THEN
        RETURN NULL;
    END IF;
    RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION "release_runtime_compat_dispatch"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run_type TEXT;
    run_key TEXT;
BEGIN
    IF TG_TABLE_NAME = 'agent_run' THEN
        run_type := NEW."agent_name";
        run_key := NEW."id";
    ELSE
        run_type := NEW."experiment_type";
        run_key := NEW."run_id";
    END IF;

    CASE run_type
        WHEN 'opposition_research' THEN
            UPDATE "campaign_strategy" cs
            SET "opposition_regeneration_claimed_at" = NULL, "opposition_dispatch_run_id" = NULL
            FROM "campaign" c
            WHERE c."organization_slug" = NEW."organization_slug" AND c."id" = cs."campaign_id"
              AND cs."opposition_dispatch_run_id" = run_key;
        WHEN 'opportunities_and_challenges' THEN
            UPDATE "campaign_strategy" cs
            SET "opportunities_regeneration_claimed_at" = NULL, "opportunities_dispatch_run_id" = NULL
            FROM "campaign" c
            WHERE c."organization_slug" = NEW."organization_slug" AND c."id" = cs."campaign_id"
              AND cs."opportunities_dispatch_run_id" = run_key;
        WHEN 'race_opponent_collection' THEN
            UPDATE "campaign" c
            SET "race_opponent_collection_claimed_at" = NULL, "race_opponent_collection_run_id" = NULL
            WHERE c."organization_slug" = NEW."organization_slug"
              AND c."race_opponent_collection_run_id" = run_key;
        WHEN 'compliance_setup' THEN
            IF lower(NEW."status"::TEXT) = 'failed' THEN
                UPDATE "tcr_compliance" t
                SET "kickoff_sent_at" = NULL
                FROM "campaign" c
                WHERE c."organization_slug" = NEW."organization_slug" AND c."id" = t."campaign_id"
                  AND c."is_pro" IS NOT TRUE AND t."agentic_run_id" = run_key
                  AND t."kickoff_sent_at" IS NOT NULL;
            END IF;
        ELSE NULL;
    END CASE;

    RETURN NEW;
END;
$$;
