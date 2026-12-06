CREATE OR REPLACE FUNCTION "classify_legacy_opponent_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('app.opponent_replacement', true) = 'on' THEN
        NEW."generated" := true;
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION "mark_runtime_compat_opponent_replacement"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('app.opponent_replacement', 'on', true);
    RETURN NULL;
END;
$$;

CREATE TRIGGER "campaign_strategy_opponent_runtime_compat_replacement"
AFTER DELETE ON "campaign_strategy_opponent"
FOR EACH STATEMENT EXECUTE FUNCTION "mark_runtime_compat_opponent_replacement"();

CREATE OR REPLACE FUNCTION "guard_runtime_compat_strategy_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."opposition_run_id" IS DISTINCT FROM NEW."opposition_run_id"
        AND "runtime_compat_is_active_run"(OLD."opposition_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opposition_research is still active'
            USING ERRCODE = '23505';
    END IF;
    IF OLD."opportunities_run_id" IS DISTINCT FROM NEW."opportunities_run_id"
        AND "runtime_compat_is_active_run"(OLD."opportunities_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opportunities_and_challenges is still active'
            USING ERRCODE = '23505';
    END IF;
    IF (OLD."opposition_persisted_at" IS DISTINCT FROM NEW."opposition_persisted_at"
        OR (OLD."opposition_persisted_at" IS NOT NULL
            AND OLD."opposition_run_id" IS DISTINCT FROM NEW."opposition_run_id"))
        AND "runtime_compat_is_compat_run"(OLD."opposition_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opposition_research publication is owned by a compatibility run'
            USING ERRCODE = '23505';
    END IF;
    IF (OLD."opportunities_persisted_at" IS DISTINCT FROM NEW."opportunities_persisted_at"
        OR (OLD."opportunities_persisted_at" IS NOT NULL
            AND OLD."opportunities_run_id" IS DISTINCT FROM NEW."opportunities_run_id"))
        AND "runtime_compat_is_compat_run"(OLD."opportunities_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opportunities_and_challenges publication is owned by a compatibility run'
            USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
END;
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

    -- This is the last line of defence against a Peerly submission that
    -- starts after the application check but before the run insert. It must
    -- run for compatibility/native writers too, not just old workers.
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
        ) OR EXISTS (
            SELECT 1 FROM "experiment_run" er
            WHERE er."organization_slug" = NEW."organization_slug"
              AND er."experiment_type" = run_type
              AND er."status" IN ('QUEUED', 'RUNNING', 'AWAITING_RESUME', 'SUPERSEDED')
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
        ) OR EXISTS (
            SELECT 1 FROM "experiment_run" er
            WHERE er."organization_slug" = NEW."organization_slug"
              AND er."experiment_type" = run_type
              AND er."status" <> 'FAILED'
              AND er."created_at" >= coverage_since
        ) THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: campaign_tracker_tasks already covers organization %',
                NEW."organization_slug" USING ERRCODE = '23505';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE FUNCTION "guard_runtime_compat_race_opponent_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF current_setting('app.compat_dispatch', true) IS DISTINCT FROM 'on'
        AND "runtime_compat_is_compat_run"(OLD."run_id")
        AND EXISTS (SELECT 1 FROM "campaign" c WHERE c."id" = OLD."campaign_id") THEN
        RETURN NULL;
    END IF;
    RETURN OLD;
END;
$$;

CREATE TRIGGER "race_opponent_runtime_compat_delete_guard"
BEFORE DELETE ON "race_opponent"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_race_opponent_delete"();

CREATE TRIGGER "race_opponent_summary_runtime_compat_delete_guard"
BEFORE DELETE ON "race_opponent_summary"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_race_opponent_delete"();

CREATE TRIGGER "race_opponent_field_analysis_runtime_compat_delete_guard"
BEFORE DELETE ON "race_opponent_field_analysis"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_race_opponent_delete"();

CREATE TRIGGER "race_opponent_standout_action_runtime_compat_delete_guard"
BEFORE DELETE ON "race_opponent_standout_action"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_race_opponent_delete"();
