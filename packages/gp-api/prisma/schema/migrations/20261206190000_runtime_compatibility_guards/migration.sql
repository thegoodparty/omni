ALTER TABLE "campaign_strategy_opponent" ALTER COLUMN "generated" SET DEFAULT true;

ALTER TABLE "campaign_strategy"
    ADD COLUMN IF NOT EXISTS "opportunities_regeneration_claimed_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "opposition_dispatch_run_id" TEXT,
    ADD COLUMN IF NOT EXISTS "opportunities_dispatch_run_id" TEXT;

ALTER TABLE "campaign"
    ADD COLUMN IF NOT EXISTS "race_opponent_collection_claimed_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "race_opponent_collection_run_id" TEXT;

CREATE OR REPLACE FUNCTION "guard_manual_opponent_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- A campaign-wide FK cascade must not leave orphaned opponents.
    IF NOT OLD."generated"
        AND current_setting('app.allow_manual_opponent_delete', true) IS DISTINCT FROM 'on'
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

CREATE OR REPLACE FUNCTION "guard_runtime_compat_dispatch"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    run_type TEXT;
    dispatch_owner TEXT;
    payload JSONB;
    target_id INTEGER;
    claimed_at TIMESTAMP(3);
    claim_time TIMESTAMP(3);
    coverage_since TIMESTAMP(3);
    filing_id TEXT;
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
        filing_id := COALESCE(payload ->> 'tcrComplianceId', payload ->> 'tcr_compliance_id');
        SELECT t."peerly_submission_started_at", t."peerly_identity_id"
        INTO claimed_at, identity_id
        FROM "tcr_compliance" t
        JOIN "campaign" c ON c."id" = t."campaign_id"
        WHERE c."organization_slug" = NEW."organization_slug"
          AND CASE WHEN filing_id IS NOT NULL THEN t."id" = filing_id
              ELSE c."id"::TEXT = COALESCE(payload ->> 'campaignId', payload ->> 'campaign_id')
          END
        FOR UPDATE OF t;

        IF identity_id IS NULL
            AND claimed_at >= (clock_timestamp() AT TIME ZONE 'UTC') - INTERVAL '5 minutes' THEN
            RAISE EXCEPTION 'A Peerly submission is in progress. Wait for it to finish or retry after 5 minutes.';
        END IF;
    END IF;

    IF current_setting('app.compat_dispatch', true) = 'on' THEN
        RETURN NEW;
    END IF;

    IF run_type IN ('opposition_research', 'opportunities_and_challenges', 'race_opponent_collection') THEN
        IF run_type = 'race_opponent_collection' THEN
            SELECT c."id", c."race_opponent_collection_claimed_at"
            INTO target_id, claimed_at
            FROM "campaign" c
            WHERE c."organization_slug" = NEW."organization_slug"
            FOR UPDATE OF c;
        ELSE
            SELECT cs."id", CASE run_type
                WHEN 'opposition_research' THEN cs."opposition_regeneration_claimed_at"
                ELSE cs."opportunities_regeneration_claimed_at"
            END
            INTO target_id, claimed_at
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
                run_type, NEW."organization_slug";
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
                NEW."organization_slug";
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
    predecessor_attempt INTEGER;
    prior_run_key TEXT;
    run_key TEXT;
BEGIN
    IF TG_TABLE_NAME = 'agent_run' THEN
        filing_id := NEW."input" ->> 'tcrComplianceId';
        run_key := NEW."id";
    ELSE
        filing_id := COALESCE(NEW."params" ->> 'tcrComplianceId', NEW."params" ->> 'tcr_compliance_id');
        run_key := NEW."run_id";
        IF filing_id IS NULL AND NEW."resume_attempts" > 0 THEN
            resume_campaign_id := NEW."params" ->> 'campaign_id';
            predecessor_attempt := NEW."resume_attempts" - 1;
        END IF;
    END IF;

    IF filing_id IS NULL AND resume_campaign_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- Dispatch may already hold the filing row lock before inserting the run.
    SELECT t."id", t."agentic_run_id" INTO filing_id, prior_run_key
    FROM "tcr_compliance" t
    JOIN "campaign" c ON c."id" = t."campaign_id"
    WHERE c."organization_slug" = NEW."organization_slug"
      AND (t."id" = filing_id OR c."id"::TEXT = resume_campaign_id)
    FOR UPDATE OF t;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    IF resume_campaign_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "experiment_run" predecessor
        WHERE predecessor."organization_slug" = NEW."organization_slug"
          AND predecessor."experiment_type" = 'compliance_setup'
          AND predecessor."status" = 'AWAITING_RESUME'
          AND predecessor."params" ->> 'campaign_id' = resume_campaign_id
          AND predecessor."resume_attempts" = predecessor_attempt
          AND predecessor."created_at" <= NEW."created_at"
    ) THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('compliance:' || filing_id));
    IF prior_run_key IS NULL OR GREATEST(
        (SELECT ar."created_at" FROM "agent_run" ar WHERE ar."id" = prior_run_key),
        (SELECT er."created_at" FROM "experiment_run" er WHERE er."run_id" = prior_run_key)
    ) < NEW."created_at" THEN
        UPDATE "tcr_compliance" SET "agentic_run_id" = run_key WHERE "id" = filing_id;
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
BEGIN
    IF NEW."agent_run_id" IS NOT NULL OR NEW."experiment_run_id" IS NOT NULL THEN
        UPDATE "user_agenda_upload" upload
        SET "published_at" = NEW."updated_at", "published_meeting_date" = NEW."meeting_date"
        WHERE upload."elected_office_id" = NEW."elected_office_id"
          AND upload."agent_run_id" IS NOT DISTINCT FROM NEW."agent_run_id"
          AND upload."experiment_run_id" IS NOT DISTINCT FROM NEW."experiment_run_id"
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
BEFORE UPDATE OF "agent_run_id", "experiment_run_id" ON "user_agenda_upload"
FOR EACH ROW WHEN (
    (NEW."agent_run_id" IS NOT NULL OR NEW."experiment_run_id" IS NOT NULL)
    AND (NEW."agent_run_id", NEW."experiment_run_id") IS DISTINCT FROM (OLD."agent_run_id", OLD."experiment_run_id")
    AND (NEW."published_at", NEW."published_meeting_date") IS NOT DISTINCT FROM (OLD."published_at", OLD."published_meeting_date")
)
EXECUTE FUNCTION "clear_runtime_compat_agenda_publication"();
