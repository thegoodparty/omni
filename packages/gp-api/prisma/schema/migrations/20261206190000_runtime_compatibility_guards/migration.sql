ALTER TABLE "campaign_strategy_opponent"
    ADD COLUMN IF NOT EXISTS "source_run_id" TEXT;

ALTER TABLE "agent_run"
    ADD COLUMN IF NOT EXISTS "dispatch_generation" TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE "experiment_run"
    ADD COLUMN IF NOT EXISTS "dispatch_generation" TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE "campaign_strategy"
    ADD COLUMN IF NOT EXISTS "opportunities_regeneration_claimed_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "opposition_dispatch_run_id" TEXT,
    ADD COLUMN IF NOT EXISTS "opportunities_dispatch_run_id" TEXT;

ALTER TABLE "campaign"
    ADD COLUMN IF NOT EXISTS "race_opponent_collection_claimed_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "race_opponent_collection_run_id" TEXT;

CREATE OR REPLACE FUNCTION "classify_legacy_opponent_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- PostgreSQL has already applied the default; the GUC distinguishes writers
    -- that know how to provide an explicit generated flag.
    IF current_setting('app.compat_dispatch', true) IS DISTINCT FROM 'on'
        AND NOT NEW."generated"
        AND NEW."ballotpedia_url" IS NULL AND NEW."website_url" IS NULL
        AND NOT (NEW."party_affiliation" = 'Unknown' AND NEW."incumbent" IS NULL) THEN
        NEW."generated" := true;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "campaign_strategy_opponent_legacy_insert_classifier"
BEFORE INSERT ON "campaign_strategy_opponent"
FOR EACH ROW EXECUTE FUNCTION "classify_legacy_opponent_insert"();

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

CREATE OR REPLACE TRIGGER "campaign_strategy_opponent_manual_delete_guard"
BEFORE DELETE ON "campaign_strategy_opponent"
FOR EACH ROW EXECUTE FUNCTION "guard_manual_opponent_delete"();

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
    IF OLD."opposition_persisted_at" IS DISTINCT FROM NEW."opposition_persisted_at"
        AND "runtime_compat_is_compat_run"(OLD."opposition_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opposition_research publication is owned by a compatibility run'
            USING ERRCODE = '23505';
    END IF;
    IF OLD."opportunities_persisted_at" IS DISTINCT FROM NEW."opportunities_persisted_at"
        AND "runtime_compat_is_compat_run"(OLD."opportunities_run_id") THEN
        RAISE EXCEPTION 'Compatibility update rejected: opportunities_and_challenges publication is owned by a compatibility run'
            USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "campaign_strategy_runtime_compat_update_guard"
BEFORE UPDATE OF "opposition_run_id", "opportunities_run_id", "opposition_persisted_at", "opportunities_persisted_at"
ON "campaign_strategy"
FOR EACH ROW WHEN (current_setting('app.compat_dispatch', true) IS DISTINCT FROM 'on')
EXECUTE FUNCTION "guard_runtime_compat_strategy_update"();

CREATE OR REPLACE FUNCTION "guard_runtime_compat_dispatch"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run_type TEXT;
    dispatch_owner TEXT;
    payload JSONB;
    target_id INTEGER;
    linked_run_id TEXT;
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
            END
            INTO target_id, claimed_at, linked_run_id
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

CREATE OR REPLACE TRIGGER "agent_run_runtime_compat_dispatch_guard"
BEFORE INSERT ON "agent_run"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_dispatch"();

CREATE OR REPLACE TRIGGER "experiment_run_runtime_compat_dispatch_guard"
BEFORE INSERT ON "experiment_run"
FOR EACH ROW EXECUTE FUNCTION "guard_runtime_compat_dispatch"();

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

CREATE OR REPLACE TRIGGER "agent_run_runtime_compat_dispatch_release"
AFTER UPDATE OF "status" ON "agent_run"
FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status"
    AND NEW."status" IN ('completed', 'failed', 'superseded'))
EXECUTE FUNCTION "release_runtime_compat_dispatch"();

CREATE OR REPLACE TRIGGER "experiment_run_runtime_compat_dispatch_release"
AFTER UPDATE OF "status" ON "experiment_run"
FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status"
    AND NEW."status" IN ('COMPLETED', 'FAILED', 'SUPERSEDED'))
EXECUTE FUNCTION "release_runtime_compat_dispatch"();

CREATE OR REPLACE FUNCTION "sync_runtime_compat_compliance_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    filing_id TEXT;
    resume_campaign_id TEXT;
    resume_params JSONB;
    predecessor_attempt INTEGER;
    expected_predecessor TEXT;
    prior_run_key TEXT;
    run_key TEXT;
BEGIN
    IF TG_TABLE_NAME = 'agent_run' THEN
        filing_id := NEW."input" ->> 'tcrComplianceId';
        run_key := NEW."id";
    ELSE
        filing_id := COALESCE(NEW."params" ->> 'tcrComplianceId', NEW."params" ->> 'tcr_compliance_id');
        run_key := NEW."run_id";
        IF NEW."resume_attempts" > 0 THEN
            resume_campaign_id := COALESCE(NEW."params" ->> 'campaignId', NEW."params" ->> 'campaign_id');
            resume_params := NEW."params";
            predecessor_attempt := NEW."resume_attempts" - 1;
            expected_predecessor := NULLIF(current_setting('app.compat_resume_predecessor', true), '');
        END IF;
    END IF;

    IF filing_id IS NULL AND predecessor_attempt IS NULL THEN
        RETURN NEW;
    END IF;

    -- Dispatch may already hold the filing row lock before inserting the run.
    SELECT t."id", t."agentic_run_id" INTO filing_id, prior_run_key
    FROM "tcr_compliance" t
    JOIN "campaign" c ON c."id" = t."campaign_id"
    WHERE c."organization_slug" = NEW."organization_slug"
      AND (filing_id IS NULL OR t."id" = filing_id)
      AND (resume_campaign_id IS NULL OR c."id"::TEXT = resume_campaign_id)
    FOR UPDATE OF t;

    IF predecessor_attempt IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "experiment_run" predecessor
        WHERE prior_run_key IS NOT NULL
          AND predecessor."run_id" = prior_run_key
          AND (
              predecessor."run_id" = expected_predecessor
              OR (expected_predecessor IS NULL
                  AND (resume_params - 'trigger') = (predecessor."params" - 'trigger')
                  AND predecessor."resume_scheduled_for" IS NULL)
          )
          AND predecessor."organization_slug" = NEW."organization_slug"
          AND predecessor."experiment_type" = 'compliance_setup'
          AND predecessor."status" = 'AWAITING_RESUME'
          AND (resume_campaign_id IS NULL OR COALESCE(
              predecessor."params" ->> 'campaignId', predecessor."params" ->> 'campaign_id'
          ) = resume_campaign_id)
          AND predecessor."resume_attempts" = predecessor_attempt
          AND predecessor."created_at" < NEW."created_at"
    ) THEN
        IF prior_run_key IS NULL THEN
            RETURN NEW;
        END IF;
        RAISE EXCEPTION 'Compatibility dispatch rejected: compliance_setup resume requires the filing''s current parked predecessor'
            USING ERRCODE = '23505';
    END IF;

    IF filing_id IS NULL THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('compliance:' || filing_id));
    IF prior_run_key IS NULL OR GREATEST(
        (SELECT ar."created_at" FROM "agent_run" ar WHERE ar."id" = prior_run_key),
        (SELECT er."created_at" FROM "experiment_run" er WHERE er."run_id" = prior_run_key)
    ) < NEW."created_at" THEN
        UPDATE "tcr_compliance"
        SET "agentic_run_id" = run_key
        WHERE "id" = filing_id AND "agentic_run_id" IS NOT DISTINCT FROM prior_run_key;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "agent_run_runtime_compat_compliance_owner"
AFTER INSERT ON "agent_run"
FOR EACH ROW WHEN (NEW."agent_name" = 'compliance_setup')
EXECUTE FUNCTION "sync_runtime_compat_compliance_owner"();

CREATE OR REPLACE TRIGGER "experiment_run_runtime_compat_compliance_owner"
AFTER INSERT ON "experiment_run"
FOR EACH ROW WHEN (NEW."experiment_type" = 'compliance_setup')
EXECUTE FUNCTION "sync_runtime_compat_compliance_owner"();

CREATE OR REPLACE FUNCTION "sync_runtime_compat_tracker_coverage"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE "campaign" c
    SET "legacy_tracker_run_created_at" = GREATEST(c."legacy_tracker_run_created_at", NEW."created_at")
    WHERE c."organization_slug" = NEW."organization_slug"
      AND (c."legacy_tracker_run_created_at" IS NULL OR c."legacy_tracker_run_created_at" < NEW."created_at");
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "agent_run_runtime_compat_tracker_coverage"
AFTER INSERT OR UPDATE OF "status" ON "agent_run"
FOR EACH ROW WHEN (NEW."agent_name" = 'campaign_tracker_tasks' AND NEW."status" = 'completed')
EXECUTE FUNCTION "sync_runtime_compat_tracker_coverage"();

CREATE OR REPLACE TRIGGER "experiment_run_runtime_compat_tracker_coverage"
AFTER INSERT OR UPDATE OF "status" ON "experiment_run"
FOR EACH ROW WHEN (NEW."experiment_type" = 'campaign_tracker_tasks' AND NEW."status" = 'COMPLETED')
EXECUTE FUNCTION "sync_runtime_compat_tracker_coverage"();

CREATE OR REPLACE FUNCTION "sync_runtime_compat_agenda_publication"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    source_submission_id TEXT;
BEGIN
    IF NEW."agent_run_id" IS NOT NULL OR NEW."experiment_run_id" IS NOT NULL THEN
        SELECT ar."input" ->> 'submissionId' INTO source_submission_id
        FROM "agent_run" ar WHERE ar."id" = NEW."agent_run_id";

        UPDATE "user_agenda_upload" upload
        SET "published_at" = NEW."updated_at", "published_meeting_date" = NEW."meeting_date"
        WHERE upload."elected_office_id" = NEW."elected_office_id"
          AND CASE WHEN source_submission_id IS NOT NULL THEN upload."submission_id" = source_submission_id
              ELSE upload."agent_run_id" IS NOT DISTINCT FROM NEW."agent_run_id"
                AND upload."experiment_run_id" IS NOT DISTINCT FROM NEW."experiment_run_id"
          END
          AND (upload."published_at" IS NULL OR upload."published_at" <= NEW."updated_at")
          AND (upload."published_at", upload."published_meeting_date")
              IS DISTINCT FROM (NEW."updated_at", NEW."meeting_date");
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "meeting_briefing_runtime_compat_agenda_publication"
AFTER INSERT OR UPDATE OF "agent_run_id", "experiment_run_id", "meeting_date", "updated_at" ON "meeting_briefing"
FOR EACH ROW EXECUTE FUNCTION "sync_runtime_compat_agenda_publication"();

CREATE OR REPLACE FUNCTION "clear_runtime_compat_agenda_publication"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW."published_at" := NULL;
    NEW."published_meeting_date" := NULL;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER "user_agenda_upload_runtime_compat_agenda_reset"
BEFORE UPDATE OF "submission_id", "agent_run_id", "experiment_run_id" ON "user_agenda_upload"
FOR EACH ROW WHEN (
    NEW."submission_id" IS DISTINCT FROM OLD."submission_id"
    OR (
        ((NEW."agent_run_id" IS NOT NULL AND NEW."agent_run_id" IS DISTINCT FROM OLD."agent_run_id")
            OR (NEW."experiment_run_id" IS NOT NULL AND NEW."experiment_run_id" IS DISTINCT FROM OLD."experiment_run_id"))
        AND (NEW."published_at", NEW."published_meeting_date") IS NOT DISTINCT FROM (OLD."published_at", OLD."published_meeting_date")
    )
)
EXECUTE FUNCTION "clear_runtime_compat_agenda_publication"();
