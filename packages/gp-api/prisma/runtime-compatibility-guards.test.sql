BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.compat_dispatch = 'off';
SET LOCAL app.allow_manual_opponent_delete = 'off';
SET LOCAL app.allow_retired_collection_recheck = 'off';
SET LOCAL app.opponent_replacement = 'off';

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-guard-test';
    owner_id INTEGER;
    campaign_id INTEGER;
    strategy_id INTEGER;
    run_type TEXT;
    conflict_detail TEXT;
    changed_rows BIGINT;
    test_time CONSTANT TIMESTAMP(3) := now();
BEGIN
    INSERT INTO "user" ("email", "updated_at", "clerk_id") VALUES ('runtime-compat-guard@example.invalid', test_time, 'user_runtime_compat_guard')
    RETURNING "id" INTO owner_id;
    INSERT INTO "organization" ("slug", "owner_id") VALUES (org, owner_id);
    INSERT INTO "campaign" ("slug", "organization_slug", "user_id", "updated_at")
    VALUES (org, org, owner_id, test_time) RETURNING "id" INTO campaign_id;
    INSERT INTO "campaign_strategy" ("campaign_id", "race_id", "updated_at")
    VALUES (campaign_id, 'race', test_time) RETURNING "id" INTO strategy_id;

    INSERT INTO "campaign_strategy_opponent" (
        "campaign_strategy_id", "full_name", "party_affiliation", "incumbent", "ballotpedia_url", "website_url", "generated"
    ) VALUES
        (strategy_id, 'Legacy manual', 'Unknown', NULL, NULL, NULL, false),
        (strategy_id, 'Legacy Ballotpedia', 'Independent', false, 'https://ballotpedia.org/Candidate', NULL, false),
        (strategy_id, 'Legacy website', 'Independent', false, NULL, 'https://example.invalid', false),
        (strategy_id, 'Legacy generated', 'Independent', NULL, NULL, NULL, true),
        (strategy_id, 'Legacy incumbent', 'Unknown', false, NULL, NULL, true);
    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "campaign_strategy_opponent" (
        "campaign_strategy_id", "full_name", "party_affiliation", "generated", "source_run_id"
    ) VALUES
        (strategy_id, 'Compat manual', 'Independent', false, NULL),
        (strategy_id, 'Compat generated', 'Unknown', true, 'compat-source'),
        (strategy_id, 'Protected manual override', 'Unknown', true, 'compat-source');
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT array_agg("full_name" ORDER BY "full_name") FROM "campaign_strategy_opponent"
        WHERE "campaign_strategy_id" = strategy_id AND "generated")
        = ARRAY['Compat generated', 'Legacy generated', 'Legacy incumbent', 'Protected manual override'];
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id;
    ASSERT (SELECT count(*) FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id AND NOT "generated") = 4;
    ASSERT (SELECT count(*) FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id AND "source_run_id" = 'compat-source') = 2;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id AND "generated" AND "source_run_id" IS NULL);
    SET LOCAL app.compat_dispatch = 'on';
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id AND "full_name" <> 'Protected manual override';
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT count(*) FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id) = 5;
    SET LOCAL app.allow_manual_opponent_delete = 'on';
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id);
    SET LOCAL app.allow_manual_opponent_delete = 'off';
    SET LOCAL app.opponent_replacement = 'off';

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-opposition-old', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    ASSERT (SELECT "opposition_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opposition-old';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-opposition-blocked', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected opposition dispatch conflict';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: opposition_research%';
    END;
    UPDATE "campaign_strategy" SET "opposition_regeneration_claimed_at" = test_time - INTERVAL '6 minutes' WHERE "id" = strategy_id;
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-opposition-agent', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    UPDATE "agent_run" SET "status" = 'failed' WHERE "id" = 'compat-opposition-old';
    UPDATE "agent_run" SET "status" = 'running' WHERE "id" = 'compat-opposition-agent';
    ASSERT (SELECT "opposition_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opposition-agent';
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-opposition-agent';
    ASSERT (SELECT "opposition_dispatch_run_id" IS NULL AND "opposition_regeneration_claimed_at" IS NULL FROM "campaign_strategy" WHERE "id" = strategy_id);

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-opportunities', org, 'opportunities_and_challenges', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    ASSERT (SELECT "opportunities_dispatch_run_id" FROM "campaign_strategy" WHERE "id" = strategy_id) = 'compat-opportunities';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-opportunities-blocked', org, 'opportunities_and_challenges', 'queued', '{"raceId":"race"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected opportunities dispatch conflict';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: opportunities_and_challenges%';
    END;
    UPDATE "agent_run" SET "status" = 'superseded' WHERE "id" = 'compat-opportunities';
    ASSERT (SELECT "opportunities_dispatch_run_id" IS NULL AND "opportunities_regeneration_claimed_at" IS NULL FROM "campaign_strategy" WHERE "id" = strategy_id);

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-collection', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-collection-agent', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected collection dispatch conflict';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: race_opponent_collection%';
    END;
    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-collection-agent', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT "race_opponent_collection_run_id" FROM "campaign" WHERE "id" = campaign_id) = 'compat-collection';
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-collection';
    ASSERT (SELECT "race_opponent_collection_run_id" IS NULL AND "race_opponent_collection_claimed_at" IS NULL FROM "campaign" WHERE "id" = campaign_id);

    ASSERT (SELECT "dispatch_generation" FROM "agent_run" WHERE "id" = 'compat-opposition-agent') = 'legacy';
    ASSERT NOT "runtime_compat_is_compat_run"('compat-opposition-old');
    ASSERT NOT "runtime_compat_is_compat_run"(NULL);

    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at") VALUES
        ('new-opportunities', org, 'opportunities_and_challenges', 'queued', '{"raceId":"race"}', '{}', '', test_time),
        ('new-opposition', org, 'opposition_research', 'queued', '{"raceId":"race"}', '{}', '', test_time);
    UPDATE "agent_run" SET "status" = 'running' WHERE "id" = 'compat-collection-agent';
    UPDATE "campaign" SET "race_opponent_collection_run_id" = 'compat-collection-agent',
        "race_opponent_collection_claimed_at" = test_time - INTERVAL '6 minutes' WHERE "id" = campaign_id;
    UPDATE "campaign_strategy" SET "opposition_run_id" = 'new-opposition',
        "opportunities_run_id" = 'new-opportunities' WHERE "id" = strategy_id;
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT "runtime_compat_is_compat_run"('new-opposition') AND "runtime_compat_is_compat_run"('new-opportunities');
    FOR run_type IN SELECT unnest(ARRAY['opposition_research', 'opportunities_and_challenges', 'race_opponent_collection']) LOOP
        BEGIN
            INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
            VALUES ('native-active-blocked', org, run_type, 'queued', '{"raceId":"race"}', '{}', '', test_time);
            RAISE EXCEPTION 'Expected linked-run conflict for % without an active lease', run_type;
        EXCEPTION WHEN unique_violation THEN
            ASSERT SQLERRM LIKE format('Compatibility dispatch rejected: %s%%active linked run%%', run_type);
        END;
    END LOOP;
    BEGIN
        UPDATE "campaign_strategy" SET "opposition_run_id" = NULL WHERE "id" = strategy_id;
        RAISE EXCEPTION 'Expected an active opposition link to be protected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility update rejected: opposition_research%still active%';
    END;
    BEGIN
        UPDATE "campaign_strategy" SET "opportunities_run_id" = 'old-unlinked-run' WHERE "id" = strategy_id;
        RAISE EXCEPTION 'Expected an active opportunities link to be protected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility update rejected: opportunities_and_challenges%still active%';
    END;
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'new-opposition';
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'new-opportunities';
    BEGIN
        UPDATE "campaign_strategy" SET "opposition_persisted_at" = test_time WHERE "id" = strategy_id;
        RAISE EXCEPTION 'Expected a stale legacy opposition completion to be rejected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility update rejected: opposition_research%publication%';
    END;
    BEGIN
        UPDATE "campaign_strategy" SET "opportunities_persisted_at" = test_time WHERE "id" = strategy_id;
        RAISE EXCEPTION 'Expected a stale legacy opportunities completion to be rejected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility update rejected: opportunities_and_challenges%publication%';
    END;
    SET LOCAL app.compat_dispatch = 'on';
    UPDATE "campaign_strategy" SET "opposition_persisted_at" = test_time,
        "opportunities_persisted_at" = test_time WHERE "id" = strategy_id;
    SET LOCAL app.compat_dispatch = 'off';
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-collection-agent';

    INSERT INTO "race_opponent_retired_outcome" ("campaign_id", "collection_started_at", "collection_status")
    VALUES (campaign_id, test_time, 'completed');
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-collection-recheck', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected a completed empty collection without an opt-in to be protected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: race_opponent_collection%completed with no results%';
    END;
    SET LOCAL app.allow_retired_collection_recheck = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-collection-recheck', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
    SET LOCAL app.allow_retired_collection_recheck = 'off';
    UPDATE "agent_run" SET "status" = 'failed' WHERE "id" = 'compat-collection-recheck';
    INSERT INTO "race_opponent" ("campaign_id", "opponent_name", "source_type", "content")
    VALUES (campaign_id, 'Candidate with results', 'campaign_plan_db', '{}');
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('compat-collection-nonempty', org, 'race_opponent_collection', 'queued', '{}', '{}', '', test_time);
    UPDATE "agent_run" SET "status" = 'failed' WHERE "id" = 'compat-collection-nonempty';

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "created_at", "updated_at")
    VALUES ('compat-tracker-agent', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time, test_time);
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-tracker-blocked', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected tracker dispatch conflict';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: campaign_tracker_tasks%';
    END;
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'compat-tracker-agent';
    DELETE FROM "agent_run" WHERE "id" = 'compat-tracker-agent';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-tracker-blocked', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected tracker coverage conflict even after pruning the run';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: campaign_tracker_tasks%';
    END;
    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "created_at", "updated_at") VALUES
        ('compat-tracker-newer', org, 'campaign_tracker_tasks', 'completed', '{}', '{}', '', test_time + INTERVAL '1 minute', test_time),
        ('compat-tracker-older', org, 'campaign_tracker_tasks', 'completed', '{}', '{}', '', test_time - INTERVAL '1 minute', test_time);
    SET LOCAL app.compat_dispatch = 'off';
    ASSERT (SELECT "legacy_tracker_run_created_at" FROM "campaign" WHERE "id" = campaign_id) = test_time + INTERVAL '1 minute';

    INSERT INTO "tcr_compliance" (
        "id", "campaign_id", "ein", "email", "committee_name", "filing_url", "website_domain", "postalAddress", "phone",
        "office_level", "updated_at", "kickoff_sent_at", "peerly_submission_started_at"
    ) VALUES ('compat-filing', campaign_id, '', '', '', '', '', '', '', 'local', test_time, test_time, test_time);
    SET LOCAL app.compat_dispatch = 'on';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('unpaid-compliance-agent', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"compat-filing"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected unpaid compat compliance to be rejected';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: compliance_setup requires a Pro campaign%';
    END;
    UPDATE "campaign" SET "is_pro" = true WHERE "id" = campaign_id;
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('compat-compliance-blocked', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"compat-filing"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected Peerly submission conflict even for compat';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: compliance_setup Peerly submission is in progress%';
        GET STACKED DIAGNOSTICS conflict_detail = PG_EXCEPTION_DETAIL;
        ASSERT conflict_detail = 'COMPAT_PEERLY_SUBMISSION';
    END;
    SET LOCAL app.compat_dispatch = 'off';
    UPDATE "tcr_compliance" SET "peerly_submission_started_at" = test_time - INTERVAL '6 minutes' WHERE "id" = 'compat-filing';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "created_at", "updated_at")
    VALUES ('compat-compliance-agent', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"compat-filing"}', '{}', '', test_time, test_time);
    ASSERT (SELECT "agentic_run_id" FROM "tcr_compliance" WHERE "id" = 'compat-filing') = 'compat-compliance-agent';

    INSERT INTO "elected_office" ("id", "organization_slug", "user_id", "updated_at") VALUES ('compat-office', org, owner_id, test_time);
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
    UPDATE "user_agenda_upload" SET "experiment_run_id" = 'compat-briefing-pmf' WHERE "id" = 'compat-upload';
    GET DIAGNOSTICS changed_rows = ROW_COUNT;
    ASSERT changed_rows = 0;
    ASSERT (SELECT "agent_run_id" = 'compat-briefing-agent' AND "experiment_run_id" IS NULL
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-03')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');

    INSERT INTO "user_agenda_upload" (
        "id", "elected_office_id", "meeting_date", "source", "uploaded_by_user_id", "agent_run_id", "experiment_run_id",
        "published_at", "published_meeting_date", "updated_at"
    ) VALUES
        ('compat-dual-pmf-upload', 'compat-office', DATE '2099-02-02', 'URL', owner_id,
            'compat-briefing-agent', 'compat-briefing-pmf', test_time, DATE '2099-02-02', test_time);
    DELETE FROM "meeting_briefing" WHERE "id" = 'compat-briefing';
    DELETE FROM "agent_run" WHERE "id" = 'compat-briefing-agent';
    ASSERT (SELECT "agent_run_id" IS NULL AND "experiment_run_id" = 'compat-briefing-pmf'
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-02-02')
        FROM "user_agenda_upload" WHERE "id" = 'compat-dual-pmf-upload');
    ASSERT (SELECT "agent_run_id" IS NULL AND "experiment_run_id" IS NULL
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-03')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "experiment_run_id" = 'compat-briefing-pmf' WHERE "id" = 'compat-upload';
    ASSERT (SELECT "experiment_run_id" = 'compat-briefing-pmf'
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-03')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "published_at" = test_time + INTERVAL '1 minute' WHERE "id" = 'compat-upload';
    ASSERT (SELECT "published_at" FROM "user_agenda_upload" WHERE "id" = 'compat-upload') = test_time + INTERVAL '1 minute';
    UPDATE "user_agenda_upload" SET "submission_id" = 'submission-two', "experiment_run_id" = NULL WHERE "id" = 'compat-upload';
    ASSERT (SELECT "published_at" IS NULL AND "published_meeting_date" IS NULL FROM "user_agenda_upload" WHERE "id" = 'compat-upload');

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at") VALUES
        ('compat-briefing-predecessor', org, 'meeting_briefing', 'superseded', '{"submissionId":"submission-two"}', '{}', '', test_time),
        ('compat-briefing-successor', org, 'meeting_briefing', 'completed', '{"submissionId":"submission-two"}', '{}', '', test_time);
    UPDATE "user_agenda_upload" SET "agent_run_id" = 'compat-briefing-predecessor' WHERE "id" = 'compat-upload';
    INSERT INTO "meeting_briefing" ("id", "elected_office_id", "meeting_date", "meeting_time", "meeting_timezone", "agent_run_id", "updated_at")
    VALUES ('compat-briefing-new', 'compat-office', DATE '2099-01-04', '19:00', 'UTC', 'compat-briefing-successor', test_time);
    ASSERT (SELECT ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-04')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    DELETE FROM "agent_run" WHERE "id" = 'compat-briefing-predecessor';
    ASSERT (SELECT "agent_run_id" IS NULL AND "submission_id" = 'submission-two'
        AND ("published_at", "published_meeting_date") = (test_time, DATE '2099-01-04')
        FROM "user_agenda_upload" WHERE "id" = 'compat-upload');
    UPDATE "user_agenda_upload" SET "published_at" = NULL, "published_meeting_date" = NULL WHERE "id" = 'compat-upload';

    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "generated", "source_run_id") VALUES
        (strategy_id, 'Manual', 'Unknown', false, NULL),
        (strategy_id, 'Generated with source', 'Unknown', true, 'new-opposition');
    DELETE FROM "campaign_strategy" WHERE "id" = strategy_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = strategy_id);
    SET LOCAL app.opponent_replacement = 'off';

END;
$$;

ROLLBACK;
