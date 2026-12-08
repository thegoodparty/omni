BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.compat_dispatch = 'on';

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-preservation';
    test_time CONSTANT TIMESTAMP(3) := now();
    owner_id INTEGER;
    test_campaign_id INTEGER;
    reader NAME;
    active_status "ExperimentRunStatus";
BEGIN
    FOREACH reader IN ARRAY ARRAY['databricks_federation', 'databricks_lakeflow']::name[] LOOP
        ASSERT NOT has_schema_privilege(reader, 'staff_agent_history', 'USAGE');
        ASSERT NOT has_any_column_privilege(reader, 'staff_agent_history.archived_run', 'SELECT');
        ASSERT NOT has_function_privilege(reader, 'staff_agent_history.preserve_legacy_runs()', 'EXECUTE');
    END LOOP;
    ASSERT NOT EXISTS (SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'databricks_lakeflow' AND schemaname = 'staff_agent_history');

    INSERT INTO "user" (email, updated_at) VALUES ('legacy-archive@example.invalid', test_time)
    RETURNING id INTO owner_id;
    INSERT INTO organization (slug, owner_id) VALUES (org, owner_id);
    INSERT INTO campaign (slug, organization_slug, user_id, is_pro, updated_at)
    VALUES (org, org, owner_id, true, test_time) RETURNING id INTO test_campaign_id;
    INSERT INTO elected_office (id, organization_slug, user_id, updated_at)
    VALUES ('legacy-archive-office', org, owner_id, test_time);

    INSERT INTO experiment_run (run_id, organization_slug, experiment_type, status, params, created_at, updated_at)
    VALUES
        ('top', org, 'top_community_issues', 'COMPLETED', '{}', test_time, test_time),
        ('trending-failed', org, 'trending_issues', 'FAILED', '{}', test_time, test_time),
        ('ordinance-complete', org, 'find_existing_ordinances', 'COMPLETED', '{}', test_time, test_time + INTERVAL '1 day'),
        ('ordinance-failed', org, 'find_existing_ordinances', 'FAILED', '{}', test_time, test_time + INTERVAL '2 days'),
        ('briefing-failed', org, 'meeting_briefing', 'FAILED', '{}', test_time, test_time),
        ('briefing-complete', org, 'meeting_briefing', 'COMPLETED', '{}', test_time, test_time),
        ('filing-linked', org, 'compliance_setup', 'FAILED', jsonb_build_object('campaign_id', test_campaign_id), test_time, test_time),
        ('filing-newer', org, 'compliance_setup', 'COMPLETED', jsonb_build_object('campaignId', test_campaign_id), test_time + INTERVAL '1 day', test_time),
        ('other-filing', org, 'compliance_setup', 'COMPLETED', jsonb_build_object('campaign_id', test_campaign_id + 1), test_time + INTERVAL '2 days', test_time);
    UPDATE experiment_run SET
        artifact_bucket = 'retained-artifacts', artifact_key = 'compliance_setup/filing-linked/artifact.json',
        duration_seconds = 30.4, cost_usd = 0.25, error = 'archivable error', priority = 'HIGH',
        stage = 'submit', data_quality = 'partial', resume_scheduled_for = test_time, resume_attempts = 3
    WHERE run_id = 'filing-linked';

    INSERT INTO tcr_compliance (
        id, campaign_id, ein, email, committee_name, filing_url, website_domain,
        "postalAddress", phone, office_level, updated_at, agentic_run_id
    ) VALUES ('archived-filing', test_campaign_id, '', '', '', '', '', '', '', 'local', test_time, 'filing-linked');
    INSERT INTO user_agenda_upload (id, elected_office_id, meeting_date, source, uploaded_by_user_id, experiment_run_id, updated_at)
    VALUES
        ('failed-upload', 'legacy-archive-office', DATE '2099-01-01', 'URL', owner_id, 'briefing-failed', test_time),
        ('unpublished-upload', 'legacy-archive-office', DATE '2099-01-02', 'URL', owner_id, 'briefing-complete', test_time),
        ('unlinked-upload', 'legacy-archive-office', DATE '2099-01-03', 'URL', owner_id, NULL, test_time);

    FOREACH active_status IN ARRAY ARRAY['QUEUED', 'RUNNING', 'AWAITING_RESUME']::"ExperimentRunStatus"[] LOOP
        UPDATE experiment_run SET status = active_status WHERE run_id = 'briefing-failed';
        BEGIN
            PERFORM staff_agent_history.preserve_legacy_runs();
            RAISE EXCEPTION 'Expected snapshot refusal for %', active_status;
        EXCEPTION WHEN raise_exception THEN
            ASSERT SQLERRM = 'Cannot preserve legacy run history while PMF runs are active';
        END;
        ASSERT NOT EXISTS (SELECT 1 FROM deploy_backfill WHERE name = '2026-12-07-legacy-run-preservation');
        ASSERT NOT EXISTS (SELECT 1 FROM staff_agent_history.archived_run WHERE organization_slug = org);
        ASSERT NOT EXISTS (SELECT 1 FROM organization_legacy_agent_coverage WHERE organization_slug = org);
    END LOOP;
    UPDATE experiment_run SET status = 'FAILED' WHERE run_id = 'briefing-failed';

    PERFORM staff_agent_history.preserve_legacy_runs();

    ASSERT EXISTS (SELECT 1 FROM deploy_backfill WHERE name = '2026-12-07-legacy-run-preservation');
    ASSERT (SELECT count(*) FROM staff_agent_history.archived_run WHERE organization_slug = org) = 9;
    ASSERT NOT EXISTS (
        SELECT to_jsonb(run) FROM experiment_run run WHERE run.organization_slug = org
        EXCEPT
        SELECT to_jsonb(run) FROM staff_agent_history.archived_run run WHERE run.organization_slug = org
    );
    ASSERT NOT EXISTS (SELECT 1 FROM agent_run WHERE organization_slug = org);
    ASSERT EXISTS (SELECT 1 FROM organization_legacy_agent_coverage
        WHERE organization_slug = org AND top_community_issues_completed_at = test_time
            AND trending_issues_completed_at IS NULL
            AND ordinance_completed_at = test_time + INTERVAL '1 day'
            AND ordinance_failed_at = test_time + INTERVAL '2 days');
    ASSERT EXISTS (SELECT 1 FROM campaign_legacy_compliance_completion WHERE campaign_id = test_campaign_id
        AND run_id = 'filing-newer' AND run_created_at = test_time + INTERVAL '1 day');
    ASSERT EXISTS (SELECT 1 FROM tcr_compliance_legacy_agentic_run WHERE filing_id = 'archived-filing'
        AND run_id = 'filing-linked' AND run_created_at = test_time AND NOT completed);
    ASSERT EXISTS (SELECT 1 FROM user_agenda_upload_legacy_briefing_run WHERE upload_id = 'failed-upload'
        AND run_id = 'briefing-failed' AND failed);
    ASSERT EXISTS (SELECT 1 FROM user_agenda_upload_legacy_briefing_run WHERE upload_id = 'unpublished-upload'
        AND run_id = 'briefing-complete' AND NOT failed);
    ASSERT NOT EXISTS (SELECT 1 FROM user_agenda_upload_legacy_briefing_run WHERE upload_id = 'unlinked-upload');

    UPDATE experiment_run SET error = 'Changed after snapshot' WHERE run_id = 'filing-linked';
    PERFORM staff_agent_history.preserve_legacy_runs();
    ASSERT (SELECT error FROM staff_agent_history.archived_run WHERE run_id = 'filing-linked') = 'archivable error';

    DELETE FROM organization WHERE slug = org;
    ASSERT NOT EXISTS (SELECT 1 FROM staff_agent_history.archived_run WHERE organization_slug = org);
    ASSERT NOT EXISTS (SELECT 1 FROM organization_legacy_agent_coverage WHERE organization_slug = org);
    ASSERT NOT EXISTS (SELECT 1 FROM campaign_legacy_compliance_completion WHERE campaign_id = test_campaign_id);
    ASSERT NOT EXISTS (SELECT 1 FROM tcr_compliance_legacy_agentic_run WHERE filing_id = 'archived-filing');
    ASSERT NOT EXISTS (SELECT 1 FROM user_agenda_upload_legacy_briefing_run WHERE upload_id = 'failed-upload');
END;
$$;

ROLLBACK;
