CREATE OR REPLACE FUNCTION "sync_runtime_compat_compliance_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    filing_id TEXT;
    resume_campaign_id TEXT;
    resume_params JSONB;
    predecessor_attempt INTEGER;
    expected_predecessor TEXT;
    matching_predecessors BIGINT;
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

    IF predecessor_attempt IS NOT NULL AND expected_predecessor IS NULL THEN
        SELECT COUNT(*), MIN(predecessor."run_id") INTO matching_predecessors, expected_predecessor
        FROM "experiment_run" predecessor
        WHERE predecessor."organization_slug" = NEW."organization_slug"
          AND predecessor."experiment_type" = 'compliance_setup'
          AND predecessor."status" = 'AWAITING_RESUME'
          AND predecessor."resume_attempts" = predecessor_attempt
          AND predecessor."resume_scheduled_for" IS NULL
          AND (resume_params - 'trigger') = (predecessor."params" - 'trigger');

        IF matching_predecessors <> 1 THEN
            RAISE EXCEPTION 'Compatibility dispatch rejected: compliance_setup legacy resume requires exactly one matching parked predecessor'
                USING ERRCODE = '23505';
        END IF;
    END IF;

    IF predecessor_attempt IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "experiment_run" predecessor
        WHERE prior_run_key IS NOT NULL
          AND predecessor."run_id" = prior_run_key
          AND predecessor."run_id" = expected_predecessor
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

CREATE FUNCTION "skip_runtime_compat_stale_agenda_link"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RETURN NULL;
END;
$$;

CREATE TRIGGER "user_agenda_upload_runtime_compat_agenda_guard"
BEFORE UPDATE OF "experiment_run_id" ON "user_agenda_upload"
FOR EACH ROW WHEN (
    OLD."agent_run_id" IS NOT NULL
    AND OLD."published_at" IS NOT NULL
    AND NEW."agent_run_id" IS NOT DISTINCT FROM OLD."agent_run_id"
    AND NEW."experiment_run_id" IS NOT NULL
    AND NEW."experiment_run_id" IS DISTINCT FROM OLD."experiment_run_id"
)
EXECUTE FUNCTION "skip_runtime_compat_stale_agenda_link"();

CREATE OR REPLACE TRIGGER "user_agenda_upload_runtime_compat_agenda_reset"
BEFORE UPDATE OF "submission_id", "agent_run_id", "experiment_run_id" ON "user_agenda_upload"
FOR EACH ROW WHEN (
    NEW."submission_id" IS DISTINCT FROM OLD."submission_id"
    OR (
        ((OLD."agent_run_id" IS NOT NULL AND NEW."agent_run_id" IS DISTINCT FROM OLD."agent_run_id")
            OR (OLD."experiment_run_id" IS NOT NULL AND NEW."experiment_run_id" IS DISTINCT FROM OLD."experiment_run_id"))
        AND ((NEW."agent_run_id" IS NOT NULL AND NEW."agent_run_id" IS DISTINCT FROM OLD."agent_run_id")
            OR (NEW."experiment_run_id" IS NOT NULL AND NEW."experiment_run_id" IS DISTINCT FROM OLD."experiment_run_id"))
        AND (NEW."published_at", NEW."published_meeting_date") IS NOT DISTINCT FROM (OLD."published_at", OLD."published_meeting_date")
    )
)
EXECUTE FUNCTION "clear_runtime_compat_agenda_publication"();
