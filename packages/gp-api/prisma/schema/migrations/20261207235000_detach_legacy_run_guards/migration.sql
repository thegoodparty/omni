BEGIN;

SET LOCAL lock_timeout = '1s';

-- Writers take the briefing/upload and run locks in different orders. An
-- exception rolls back the entire lock attempt before we sleep or retry.
DO $$
BEGIN
    FOR attempt IN 1..250 LOOP
        BEGIN
            -- Replacing a trigger takes SHARE ROW EXCLUSIVE.
            LOCK TABLE ONLY public.agent_run IN SHARE ROW EXCLUSIVE MODE NOWAIT;

            -- Dropping an FK also takes ACCESS EXCLUSIVE on the referenced table.
            LOCK TABLE ONLY public.experiment_run, ONLY public.meeting_briefing,
                ONLY public.meeting_resource_location, ONLY public.user_agenda_upload,
                ONLY public.ordinance_code_record IN ACCESS EXCLUSIVE MODE NOWAIT;

            LOCK TABLE ONLY public.campaign_strategy, ONLY public.race_opponent,
                ONLY public.race_opponent_summary, ONLY public.race_opponent_field_analysis,
                ONLY public.race_opponent_standout_action IN ACCESS SHARE MODE NOWAIT;

            IF to_regclass('legacy_run_guard.protected_owner') IS NOT NULL THEN
                LOCK TABLE ONLY legacy_run_guard.protected_owner
                    IN SHARE ROW EXCLUSIVE MODE NOWAIT;
            END IF;

            -- The backfill's FK takes row locks. Exclude row-locking readers as
            -- well as writers, without blocking ordinary SELECTs.
            LOCK TABLE ONLY public.organization IN EXCLUSIVE MODE NOWAIT;
            EXIT;
        EXCEPTION WHEN lock_not_available THEN
            IF attempt = 250 THEN
                RAISE;
            END IF;
            PERFORM pg_sleep(0.1);
        END;
    END LOOP;
END;
$$;

CREATE SCHEMA IF NOT EXISTS legacy_run_guard;

CREATE TABLE IF NOT EXISTS legacy_run_guard.protected_owner (
    run_id TEXT PRIMARY KEY,
    organization_slug TEXT NOT NULL
);

-- Prisma can reset public in a shadow database without resetting this schema.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'legacy_run_guard.protected_owner'::regclass
            AND conname = 'protected_owner_organization_slug_fkey'
    ) THEN
        ALTER TABLE legacy_run_guard.protected_owner
            ADD CONSTRAINT protected_owner_organization_slug_fkey
            FOREIGN KEY (organization_slug) REFERENCES public.organization(slug)
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS protected_owner_organization_slug_idx
    ON legacy_run_guard.protected_owner (organization_slug);

REVOKE ALL ON SCHEMA legacy_run_guard FROM PUBLIC, databricks_federation, databricks_lakeflow;
REVOKE ALL ON TABLE legacy_run_guard.protected_owner FROM PUBLIC, databricks_federation, databricks_lakeflow;

-- Native writers never bind a new PMF ID. Keep only the historic ownership
-- facts that the strategy and opponent fences still need.
INSERT INTO legacy_run_guard.protected_owner (run_id, organization_slug)
SELECT er.run_id, er.organization_slug
FROM public.experiment_run er
WHERE er.dispatch_generation = 'compat'
    AND er.run_id IN (
        SELECT opposition_run_id FROM public.campaign_strategy
        UNION ALL SELECT opportunities_run_id FROM public.campaign_strategy
        UNION ALL SELECT run_id FROM public.race_opponent
        UNION ALL SELECT run_id FROM public.race_opponent_summary
        UNION ALL SELECT run_id FROM public.race_opponent_field_analysis
        UNION ALL SELECT run_id FROM public.race_opponent_standout_action
    );

CREATE OR REPLACE FUNCTION "runtime_compat_is_compat_run"(run_id TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.agent_run ar WHERE ar.id = $1 AND ar.dispatch_generation = 'compat'
    ) OR EXISTS (
        SELECT 1 FROM legacy_run_guard.protected_owner r WHERE r.run_id = $1
    );
$$;

CREATE OR REPLACE FUNCTION "runtime_compat_is_active_run"(run_id TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.agent_run ar WHERE ar.id = $1 AND ar.status IN ('queued', 'running')
    );
$$;

CREATE OR REPLACE FUNCTION "guard_runtime_compat_dispatch"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run_type TEXT;
    dispatch_owner TEXT;
    payload JSONB;
    target_id INTEGER;
    linked_run_id TEXT;
    persisted_at TIMESTAMP(3);
    claimed_at TIMESTAMP(3);
    claim_time TIMESTAMP(3);
    coverage_since TIMESTAMP(3);
    is_pro BOOLEAN;
    identity_id TEXT;
BEGIN
    IF TG_TABLE_NAME = 'agent_run' THEN
        run_type := NEW."agent_name";
        dispatch_owner := NEW."id";
        payload := NEW."input";
    ELSE
        run_type := NEW."experiment_type";
        dispatch_owner := NEW."run_id";
        payload := NEW."params";
    END IF;

    -- A Peerly submission can start between the app check and the insert.
    IF run_type = 'compliance_setup' THEN
        SELECT t."peerly_submission_started_at", t."peerly_identity_id"
        INTO claimed_at, identity_id
        FROM "tcr_compliance" t
        JOIN "campaign" c ON c."id" = t."campaign_id"
        WHERE c."organization_slug" = NEW."organization_slug"
        FOR UPDATE OF t;

        SELECT c."is_pro" INTO is_pro
        FROM "campaign" c
        WHERE c."organization_slug" = NEW."organization_slug"
        FOR SHARE OF c;

        IF is_pro IS NOT TRUE THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: compliance_setup requires a Pro campaign'
                USING ERRCODE = '23505';
        END IF;
        IF identity_id IS NULL
            AND claimed_at >= (clock_timestamp() AT TIME ZONE 'UTC') - INTERVAL '5 minutes' THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: compliance_setup Peerly submission is in progress. Wait for it to finish or retry after 5 minutes.'
                USING ERRCODE = '23505', DETAIL = 'COMPAT_PEERLY_SUBMISSION';
        END IF;
    END IF;

    IF current_setting('app.compat_dispatch', true) = 'on' THEN
        NEW."dispatch_generation" := 'compat';
        RETURN NEW;
    END IF;

    IF run_type IN ('opposition_research', 'opportunities_and_challenges', 'race_opponent_collection') THEN
        IF run_type = 'race_opponent_collection' THEN
            SELECT c."id", c."race_opponent_collection_claimed_at", c."race_opponent_collection_run_id"
            INTO target_id, claimed_at, linked_run_id
            FROM "campaign" c
            WHERE c."organization_slug" = NEW."organization_slug"
            FOR UPDATE OF c;
        ELSE
            SELECT cs."id", CASE run_type
                WHEN 'opposition_research' THEN cs."opposition_regeneration_claimed_at"
                ELSE cs."opportunities_regeneration_claimed_at"
            END, CASE run_type
                WHEN 'opposition_research' THEN cs."opposition_run_id"
                ELSE cs."opportunities_run_id"
            END, CASE run_type
                WHEN 'opposition_research' THEN cs."opposition_persisted_at"
                ELSE cs."opportunities_persisted_at"
            END
            INTO target_id, claimed_at, linked_run_id, persisted_at
            FROM "campaign_strategy" cs
            JOIN "campaign" c ON c."id" = cs."campaign_id"
            WHERE c."organization_slug" = NEW."organization_slug"
              AND cs."race_id" = COALESCE(payload ->> 'raceId', payload ->> 'race_id')
            FOR UPDATE OF cs;
        END IF;

        IF target_id IS NULL THEN
            RETURN NEW;
        END IF;

        claim_time := clock_timestamp() AT TIME ZONE 'UTC';
        IF claimed_at >= claim_time - INTERVAL '5 minutes' THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: % already has an active claim for organization %',
                run_type, NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
        IF "runtime_compat_is_active_run"(linked_run_id) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: % already has an active linked run for organization %',
                run_type, NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
        IF persisted_at IS NOT NULL AND "runtime_compat_is_compat_run"(linked_run_id) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: % publication is owned by a compatibility run for organization %',
                run_type, NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
        IF run_type = 'race_opponent_collection'
            AND current_setting('app.allow_retired_collection_recheck', true) IS DISTINCT FROM 'on'
            AND EXISTS (
                SELECT 1 FROM "race_opponent_retired_outcome" o
                WHERE o."campaign_id" = target_id AND o."collection_status" = 'completed'
            ) AND NOT EXISTS (
                SELECT 1 FROM "race_opponent" o WHERE o."campaign_id" = target_id
            ) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: race_opponent_collection already completed with no results for organization %',
                NEW."organization_slug" USING ERRCODE = '23505';
        END IF;

        CASE run_type
            WHEN 'opposition_research' THEN
                UPDATE "campaign_strategy"
                SET "opposition_regeneration_claimed_at" = claim_time,
                    "opposition_dispatch_run_id" = dispatch_owner
                WHERE "id" = target_id;
            WHEN 'opportunities_and_challenges' THEN
                UPDATE "campaign_strategy"
                SET "opportunities_regeneration_claimed_at" = claim_time,
                    "opportunities_dispatch_run_id" = dispatch_owner
                WHERE "id" = target_id;
            ELSE
                UPDATE "campaign"
                SET "race_opponent_collection_claimed_at" = claim_time,
                    "race_opponent_collection_run_id" = dispatch_owner
                WHERE "id" = target_id;
        END CASE;
    ELSIF run_type IN ('top_community_issues', 'trending_issues') THEN
        PERFORM pg_advisory_xact_lock(hashtext('community-issue:' || NEW."organization_slug" || ':' || run_type));

        IF EXISTS (
            SELECT 1 FROM "agent_run" ar
            WHERE ar."organization_slug" = NEW."organization_slug"
              AND ar."agent_name" = run_type
              AND ar."status" IN ('queued', 'running')
        ) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: % already has a blocking run for organization %',
                run_type, NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
    ELSIF run_type = 'campaign_tracker_tasks' THEN
        PERFORM pg_advisory_xact_lock(hashtext('tracker:' || NEW."organization_slug"));
        coverage_since := (clock_timestamp() AT TIME ZONE 'UTC') - INTERVAL '6 days';

        IF EXISTS (
            SELECT 1 FROM "campaign" c
            WHERE c."organization_slug" = NEW."organization_slug"
              AND c."legacy_tracker_run_created_at" >= coverage_since
        ) OR EXISTS (
            SELECT 1 FROM "agent_run" ar
            WHERE ar."organization_slug" = NEW."organization_slug"
              AND ar."agent_name" = run_type
              AND ar."status" <> 'failed'
              AND ar."created_at" >= coverage_since
        ) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: campaign_tracker_tasks already covers organization %',
                NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION "sync_native_compliance_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    input_filing_id TEXT := NEW."input" ->> 'tcrComplianceId';
    prior_run_key TEXT;
BEGIN
    IF input_filing_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT t."agentic_run_id" INTO prior_run_key
    FROM "tcr_compliance" t
    JOIN "campaign" c ON c."id" = t."campaign_id"
    WHERE c."organization_slug" = NEW."organization_slug" AND t."id" = input_filing_id
    FOR UPDATE OF t;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('compliance:' || input_filing_id));
    IF prior_run_key IS NULL OR GREATEST(
        (SELECT ar."created_at" FROM "agent_run" ar WHERE ar."id" = prior_run_key),
        (SELECT r."run_created_at" FROM "tcr_compliance_legacy_agentic_run" r
            WHERE r."filing_id" = input_filing_id AND r."run_id" = prior_run_key)
    ) < NEW."created_at" THEN
        UPDATE "tcr_compliance"
        SET "agentic_run_id" = NEW."id"
        WHERE "id" = input_filing_id AND "agentic_run_id" IS NOT DISTINCT FROM prior_run_key;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "agent_run_runtime_compat_compliance_owner"
AFTER INSERT ON "agent_run"
FOR EACH ROW WHEN (NEW."agent_name" = 'compliance_setup')
EXECUTE FUNCTION "sync_native_compliance_owner"();

CREATE OR REPLACE FUNCTION "set_ordinance_source_run_created_at"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."agent_run_id" IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW."agent_run_id" IS NOT DISTINCT FROM OLD."agent_run_id" THEN
        RETURN NEW;
    END IF;

    SELECT ar."created_at" INTO NEW."source_run_created_at"
    FROM "agent_run" ar WHERE ar."id" = NEW."agent_run_id";
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "ordinance_code_record_source_run_created_at"
BEFORE INSERT OR UPDATE OF "agent_run_id" ON "ordinance_code_record"
FOR EACH ROW EXECUTE FUNCTION "set_ordinance_source_run_created_at"();

ALTER TABLE "meeting_briefing" DROP CONSTRAINT "meeting_briefing_experiment_run_id_fkey";
ALTER TABLE "meeting_resource_location" DROP CONSTRAINT "meeting_resource_location_experiment_run_id_fkey";
ALTER TABLE "user_agenda_upload" DROP CONSTRAINT "user_agenda_upload_experiment_run_id_fkey";
ALTER TABLE "ordinance_code_record" DROP CONSTRAINT "ordinance_code_record_experiment_run_id_fkey";

COMMIT;
