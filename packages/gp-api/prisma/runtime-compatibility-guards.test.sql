BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.compat_dispatch = 'off';
SET LOCAL app.allow_manual_opponent_delete = 'off';

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-guard-test';
    owner_id INTEGER;
    campaign_id INTEGER;
    strategy_id INTEGER;
    test_time CONSTANT TIMESTAMP(3) := now();
BEGIN
    INSERT INTO "user" ("email", "updated_at") VALUES ('runtime-compat-guard@example.invalid', test_time)
    RETURNING "id" INTO owner_id;
    INSERT INTO "organization" ("slug", "owner_id") VALUES (org, owner_id);
    INSERT INTO "campaign" ("slug", "organization_slug", "user_id", "updated_at")
    VALUES (org, org, owner_id, test_time) RETURNING "id" INTO campaign_id;
    INSERT INTO "campaign_strategy" ("campaign_id", "race_id", "updated_at")
    VALUES (campaign_id, 'race', test_time) RETURNING "id" INTO strategy_id;

    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation")
    VALUES (strategy_id, 'Legacy', 'Unknown');
    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "generated")
    VALUES (strategy_id, 'Manual', 'Unknown', false);
    ASSERT (SELECT "generated" FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id AND "full_name" = 'Legacy');
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id;
    ASSERT (SELECT array_agg("full_name") FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id) = ARRAY['Manual'];
    SET LOCAL app.allow_manual_opponent_delete = 'on';
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id);
    SET LOCAL app.allow_manual_opponent_delete = 'off';

    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "updated_at")
    VALUES ('compat-opposition-pmf', org, 'opposition_research', '{"race_id":"race"}', test_time);
    ASSERT (SELECT "opposition_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opposition-pmf';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-opposition-blocked', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected opposition dispatch conflict';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: opposition_research%';
    END;
    UPDATE "campaign_strategy" SET "opposition_regeneration_claimed_at" = test_time - INTERVAL '6 minutes' WHERE "id" = strategy_id;
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-opposition-agent', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    UPDATE "experiment_run" SET "status" = 'FAILED' WHERE "run_id" = 'compat-opposition-pmf';
    UPDATE "agent_run" SET "status" = 'running' WHERE "id" = 'compat-opposition-agent';
    ASSERT (SELECT "opposition_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opposition-agent';
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-opposition-agent';
    ASSERT (SELECT "opposition_dispatch_run_id" IS NULL AND "opposition_regeneration_claimed_at" IS NULL FROM "campaign_strategy" WHERE "id" = strategy_id);

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-opportunities', org, 'opportunities_and_challenges', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    ASSERT (SELECT "opportunities_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opportunities';
    BEGIN
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "updated_at")
        VALUES ('compat-opportunities-blocked', org, 'opportunities_and_challenges', '{"race_id":"race"}', test_time);
        RAISE EXCEPTION 'Expected opportunities dispatch conflict';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: opportunities_and_challenges%';
    END;
    UPDATE "agent_run" SET "status" = 'superseded' WHERE "id" = 'compat-opportunities';
    ASSERT (SELECT "opportunities_dispatch_run_id" IS NULL AND "opportunities_regeneration_claimed_at" IS NULL FROM "campaign_strategy" WHERE "id" = strategy_id);

    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
    VALUES ('compat-collection', org, 'race_opponent_collection', test_time);
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-collection-agent', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected collection dispatch conflict';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: race_opponent_collection%';
    END;
    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-collection-agent', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT "race_opponent_collection_run_id" FROM "campaign" WHERE "id" = campaign_id) = 'compat-collection';
    UPDATE "experiment_run" SET "status" = 'COMPLETED' WHERE "run_id" = 'compat-collection';
    ASSERT (SELECT "race_opponent_collection_run_id" IS NULL AND "race_opponent_collection_claimed_at" IS NULL FROM "campaign" WHERE "id" = campaign_id);

    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "created_at", "updated_at")
    VALUES ('compat-tracker-failed', org, 'campaign_tracker_tasks', 'FAILED', test_time, test_time);
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "created_at", "updated_at")
    VALUES ('compat-tracker-agent', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time, test_time);
    BEGIN
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
        VALUES ('compat-tracker-blocked', org, 'campaign_tracker_tasks', test_time);
        RAISE EXCEPTION 'Expected tracker dispatch conflict';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: campaign_tracker_tasks%';
    END;
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-tracker-agent';
    DELETE FROM "agent_run" WHERE "id" = 'compat-tracker-agent';
    BEGIN
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
        VALUES ('compat-tracker-blocked', org, 'campaign_tracker_tasks', test_time);
        RAISE EXCEPTION 'Expected tracker coverage conflict even after pruning the run';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: campaign_tracker_tasks%';
    END;
    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "created_at", "updated_at") VALUES
        ('compat-tracker-pmf-newer', org, 'campaign_tracker_tasks', 'COMPLETED', test_time + INTERVAL '1 minute', test_time),
        ('compat-tracker-pmf-older', org, 'campaign_tracker_tasks', 'COMPLETED', test_time - INTERVAL '1 minute', test_time);
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT "legacy_tracker_run_created_at" FROM "campaign" WHERE "id" = campaign_id) = test_time + INTERVAL '1 minute';

    INSERT INTO "tcr_compliance" (
        "id", "campaign_id", "ein", "email", "committee_name", "filing_url", "website_domain", "postalAddress", "phone",
        "office_level", "updated_at", "kickoff_sent_at", "peerly_submission_started_at"
    ) VALUES ('compat-filing', campaign_id, '', '', '', '', '', '', '', 'local', test_time, test_time, test_time);
    BEGIN
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "updated_at")
        VALUES ('compat-compliance-blocked', org, 'compliance_setup', jsonb_build_object('campaign_id', campaign_id), test_time);
        RAISE EXCEPTION 'Expected Peerly submission conflict';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM LIKE 'A Peerly submission is in progress%';
    END;
    UPDATE "tcr_compliance" SET "peerly_submission_started_at" = test_time - INTERVAL '6 minutes' WHERE "id" = 'compat-filing';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "created_at", "updated_at")
    VALUES ('compat-compliance-agent', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"compat-filing"}', '{}', '', test_time, test_time);
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-compliance-agent';
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "created_at", "updated_at") VALUES
        ('compat-compliance-pmf', org, 'compliance_setup', '{"tcrComplianceId":"compat-filing"}', test_time + INTERVAL '1 minute', test_time),
        ('compat-compliance-older', org, 'compliance_setup', '{"tcrComplianceId":"compat-filing"}', test_time - INTERVAL '1 minute', test_time);
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-compliance-pmf';
    UPDATE "agent_run" SET "status" = 'failed' WHERE "id" = 'compat-compliance-agent';
    ASSERT (SELECT "kickoff_sent_at" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = test_time;
    UPDATE "experiment_run" SET "status" = 'FAILED' WHERE "run_id" = 'compat-compliance-pmf';
    ASSERT (SELECT "kickoff_sent_at" IS NULL FROM "tcr_compliance" WHERE "id" = 'compat-filing');
    UPDATE "campaign" SET "is_pro" = true WHERE "id" = campaign_id;
    UPDATE "tcr_compliance" SET "agentic_run_id" = 'compat-compliance-older', "kickoff_sent_at" = test_time WHERE "id" = 'compat-filing';
    UPDATE "experiment_run" SET "status" = 'FAILED' WHERE "run_id" = 'compat-compliance-older';
    ASSERT (SELECT "kickoff_sent_at" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = test_time;

    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "resume_attempts", "created_at", "updated_at") VALUES
        ('compat-legacy-kickoff', org, 'compliance_setup', jsonb_build_object('campaign_id', campaign_id), 0, test_time, test_time),
        ('compat-legacy-missing-predecessor', org, 'compliance_setup', jsonb_build_object('campaign_id', campaign_id), 1, test_time + INTERVAL '1 minute', test_time);
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-compliance-older';
    UPDATE "tcr_compliance" SET "agentic_run_id" = 'compat-legacy-kickoff' WHERE "id" = 'compat-filing';
    UPDATE "experiment_run" SET "status" = 'AWAITING_RESUME' WHERE "run_id" = 'compat-legacy-kickoff';
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "resume_attempts", "created_at", "updated_at")
    VALUES ('compat-legacy-wrong-attempt', org, 'compliance_setup', jsonb_build_object('campaign_id', campaign_id), 2, test_time + INTERVAL '2 minutes', test_time);
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-legacy-kickoff';
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "resume_attempts", "created_at", "updated_at")
    VALUES ('compat-legacy-resume', org, 'compliance_setup', jsonb_build_object('campaign_id', campaign_id), 1, test_time + INTERVAL '1 minute', test_time);
    UPDATE "experiment_run" SET "status" = 'SUPERSEDED' WHERE "run_id" = 'compat-legacy-kickoff';
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-legacy-resume';
    UPDATE "campaign" SET "is_pro" = false WHERE "id" = campaign_id;
    UPDATE "experiment_run" SET "status" = 'FAILED' WHERE "run_id" = 'compat-legacy-resume';
    ASSERT (SELECT "kickoff_sent_at" IS NULL FROM "tcr_compliance" WHERE "id" = 'compat-filing');

    INSERT INTO "elected_office" ("id", "organization_slug", "user_id", "updated_at") VALUES ('compat-office', org, owner_id, test_time);
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
    VALUES ('compat-briefing-pmf', org, 'meeting_briefing', test_time);
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-briefing-agent', org, 'meeting_briefing', 'queued', '{}', '{}', '', test_time);
    INSERT INTO "user_agenda_upload" ("id", "elected_office_id", "meeting_date", "source", "uploaded_by_user_id", "experiment_run_id", "updated_at")
    VALUES ('compat-upload', 'compat-office', DATE '2099-01-01', 'URL', owner_id, 'compat-briefing-pmf', test_time);
    INSERT INTO "meeting_briefing" ("id", "elected_office_id", "meeting_date", "meeting_time", "meeting_timezone", "experiment_run_id", "updated_at")
    VALUES ('compat-briefing', 'compat-office', DATE '2099-01-02', '19:00', 'UTC', 'compat-briefing-pmf', test_time);
    ASSERT (SELECT ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-02') FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "meeting_briefing" SET "updated_at" = test_time - INTERVAL '1 minute', "meeting_date" = DATE '2099-01-03' WHERE "id" = 'compat-briefing';
    ASSERT (SELECT ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-02') FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "experiment_run_id" = NULL, "agent_run_id" = 'compat-briefing-agent' WHERE "id" = 'compat-upload';
    ASSERT (SELECT "published_at" IS NULL AND "published_meeting_date" IS NULL FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "meeting_briefing" SET "experiment_run_id" = NULL, "agent_run_id" = 'compat-briefing-agent', "updated_at" = test_time WHERE "id" = 'compat-briefing';
    ASSERT (SELECT ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-03') FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    DELETE FROM "meeting_briefing" WHERE "id" = 'compat-briefing';
    DELETE FROM "agent_run" WHERE "id" = 'compat-briefing-agent';
    ASSERT (SELECT "agent_run_id" IS NULL AND "experiment_run_id" IS NULL
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-03')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "experiment_run_id" = 'compat-briefing-pmf', "published_at" = test_time + INTERVAL '1 minute' WHERE "id" = 'compat-upload';
    ASSERT (SELECT "published_at" FROM "user_agenda_upload" WHERE "id" = 'compat-upload') = test_time + INTERVAL '1 minute';

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at") VALUES
        ('compat-briefing-predecessor', org, 'meeting_briefing', 'superseded', '{"submissionId":"original"}', '{}', '', test_time),
        ('compat-briefing-successor', org, 'meeting_briefing', 'completed', '{"submissionId":"original"}', '{}', '', test_time);
    UPDATE "user_agenda_upload" SET "experiment_run_id" = NULL, "agent_run_id" = 'compat-briefing-predecessor', "submission_id" = 'original'
    WHERE "id" = 'compat-upload';
    INSERT INTO "meeting_briefing" ("id", "elected_office_id", "meeting_date", "meeting_time", "meeting_timezone", "agent_run_id", "updated_at")
    VALUES ('compat-native-briefing', 'compat-office', DATE '2099-01-04', '19:00', 'UTC', 'compat-briefing-successor', test_time);
    ASSERT (SELECT ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-04') FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "submission_id" = 'replacement' WHERE "id" = 'compat-upload';
    ASSERT (SELECT "published_at" IS NULL AND "published_meeting_date" IS NULL FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "meeting_briefing" SET "agent_run_id" = 'compat-briefing-predecessor', "updated_at" = test_time + INTERVAL '1 minute'
    WHERE "id" = 'compat-native-briefing';
    ASSERT (SELECT "published_at" IS NULL AND "published_meeting_date" IS NULL FROM "user_agenda_upload" WHERE "id" = 'compat-upload');

    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "generated")
    VALUES (strategy_id, 'Manual', 'Unknown', false);
    DELETE FROM "campaign_strategy" WHERE "id" = strategy_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id);

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "artifact", "updated_at")
    VALUES ('compat-opposition-backfill', org, 'opposition_research', 'completed',
        '{"raceId":"race","campaignStrategyContext":{"candidateCount":2}}', '{}', '',
        '{"opponents":[{"full_name":"Inside grace","party_affiliation":"Independent","incumbent":false},{"full_name":"Outside grace","party_affiliation":"Independent","incumbent":false}]}', test_time);
    INSERT INTO "campaign_strategy" ("campaign_id", "race_id", "opposition_run_id", "opposition_persisted_at", "updated_at")
    VALUES (campaign_id, 'race', 'compat-opposition-backfill', test_time, test_time) RETURNING "id" INTO strategy_id;
    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "incumbent", "generated", "created_at") VALUES
        (strategy_id, 'Inside grace', 'Independent', false, false, test_time + INTERVAL '5 seconds'),
        (strategy_id, 'Outside grace', 'Independent', false, false, test_time + INTERVAL '5.001 seconds');
END;
$$;

\ir schema/migrations/20261206180100_backfill_runtime_compatibility/migration.sql

DO $$
BEGIN
    ASSERT (SELECT array_agg(o."full_name" ORDER BY o."full_name")
        FROM "campaign_strategy_opponent" o JOIN "campaign_strategy" cs ON cs."id" = o."campaign_strategy_id"
        WHERE cs."opposition_run_id" = 'compat-opposition-backfill' AND o."generated") = ARRAY['Inside grace'];
END;
$$;

ROLLBACK;
