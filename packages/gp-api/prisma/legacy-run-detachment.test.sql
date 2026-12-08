BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.compat_dispatch = 'on';

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-detachment';
    test_time CONSTANT TIMESTAMP(3) := now();
    owner_id INTEGER;
    test_campaign_id INTEGER;
    conflict_detail TEXT;
BEGIN
    INSERT INTO "user" (email, updated_at) VALUES ('run-detachment@example.invalid', test_time)
    RETURNING id INTO owner_id;
    INSERT INTO organization (slug, owner_id) VALUES (org, owner_id);
    INSERT INTO campaign (slug, organization_slug, user_id, is_pro, updated_at)
    VALUES (org, org, owner_id, true, test_time) RETURNING id INTO test_campaign_id;
    INSERT INTO elected_office (id, organization_slug, user_id, updated_at)
    VALUES ('detach-office', org, owner_id, test_time);

    INSERT INTO experiment_run (run_id, organization_slug, experiment_type, status, updated_at)
    VALUES ('detach-pmf', org, 'meeting_briefing', 'COMPLETED', test_time);
    INSERT INTO user_agenda_upload (id, elected_office_id, meeting_date, source, uploaded_by_user_id, experiment_run_id, updated_at)
    VALUES ('detach-upload', 'detach-office', DATE '2099-01-01', 'URL', owner_id, 'detach-pmf', test_time);
    INSERT INTO meeting_briefing (id, elected_office_id, meeting_date, meeting_time, meeting_timezone, experiment_run_id, updated_at)
    VALUES ('detach-briefing', 'detach-office', DATE '2099-01-01', '19:00', 'UTC', 'detach-pmf', test_time);
    INSERT INTO meeting_resource_location (id, elected_office_id, type, description, experiment_run_id, updated_at)
    VALUES ('detach-location', 'detach-office', 'AGENDA', 'Location', 'detach-pmf', test_time);
    INSERT INTO ordinance_code_record (
        id, organization_slug, code_found, data_quality, confidence, place, state, verified_evidence,
        experiment_run_id, source_run_created_at, artifact_bucket, artifact_key, toc_source_run_id, verified_at, updated_at
    ) VALUES ('detach-ordinance', org, true, 'OK', 'HIGH', 'City', 'CA', 'Evidence',
        'detach-pmf', test_time, 'bucket', 'code/detach-pmf/artifact.json', 'detach-pmf', test_time, test_time);

    UPDATE experiment_run SET run_id = 'detach-renamed' WHERE run_id = 'detach-pmf';
    DELETE FROM experiment_run WHERE run_id = 'detach-renamed';
    ASSERT (SELECT experiment_run_id = 'detach-pmf' FROM meeting_briefing WHERE id = 'detach-briefing');
    ASSERT (SELECT experiment_run_id = 'detach-pmf' FROM meeting_resource_location WHERE id = 'detach-location');
    ASSERT (SELECT experiment_run_id = 'detach-pmf' AND published_at = test_time
        FROM user_agenda_upload WHERE id = 'detach-upload');
    ASSERT (SELECT experiment_run_id = 'detach-pmf' AND toc_source_run_id = 'detach-pmf'
        AND source_run_created_at = test_time AND artifact_key = 'code/detach-pmf/artifact.json'
        FROM ordinance_code_record WHERE id = 'detach-ordinance');

    ALTER TABLE experiment_run RENAME TO fixture_legacy_source;

    INSERT INTO agent_run (id, organization_slug, agent_name, status, input, manifest, shape_hash, created_at, updated_at) VALUES
        ('detach-native-briefing', org, 'meeting_briefing', 'completed', '{"submissionId":"detach-submission"}', '{}', '', test_time, test_time),
        ('detach-native-ordinance', org, 'find_existing_ordinances', 'completed', '{}', '{}', '', test_time + INTERVAL '1 minute', test_time);
    UPDATE user_agenda_upload SET submission_id = 'detach-submission', agent_run_id = 'detach-native-briefing'
    WHERE id = 'detach-upload';
    ASSERT (SELECT published_at IS NULL FROM user_agenda_upload WHERE id = 'detach-upload');
    UPDATE meeting_briefing SET agent_run_id = 'detach-native-briefing', experiment_run_id = NULL
    WHERE id = 'detach-briefing';
    ASSERT (SELECT published_at = test_time AND published_meeting_date = DATE '2099-01-01'
        FROM user_agenda_upload WHERE id = 'detach-upload');
    UPDATE meeting_resource_location SET agent_run_id = 'detach-native-briefing' WHERE id = 'detach-location';
    BEGIN
        DELETE FROM agent_run WHERE id = 'detach-native-briefing';
        RAISE EXCEPTION 'Expected the native briefing FK to restrict deletion';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    DELETE FROM meeting_briefing WHERE id = 'detach-briefing';
    DELETE FROM agent_run WHERE id = 'detach-native-briefing';
    ASSERT (SELECT agent_run_id IS NULL AND experiment_run_id = 'detach-pmf'
        FROM meeting_resource_location WHERE id = 'detach-location');
    ASSERT (SELECT agent_run_id IS NULL AND experiment_run_id = 'detach-pmf' AND published_at = test_time
        FROM user_agenda_upload WHERE id = 'detach-upload');

    UPDATE ordinance_code_record SET agent_run_id = 'detach-native-ordinance', experiment_run_id = NULL
    WHERE id = 'detach-ordinance';
    DELETE FROM agent_run WHERE id = 'detach-native-ordinance';
    ASSERT (SELECT agent_run_id IS NULL AND source_run_created_at = test_time + INTERVAL '1 minute'
        FROM ordinance_code_record WHERE id = 'detach-ordinance');

    INSERT INTO tcr_compliance (
        id, campaign_id, ein, email, committee_name, filing_url, website_domain, "postalAddress", phone,
        office_level, updated_at, agentic_run_id, kickoff_sent_at, peerly_submission_started_at
    ) VALUES ('detach-filing', test_campaign_id, '', '', '', '', '', '', '', 'local', test_time,
        'detach-filing-pmf', test_time, test_time);
    INSERT INTO tcr_compliance_legacy_agentic_run (filing_id, run_id, run_created_at, completed)
    VALUES ('detach-filing', 'detach-filing-pmf', test_time, false);

    BEGIN
        INSERT INTO agent_run (id, organization_slug, agent_name, status, input, manifest, shape_hash, updated_at)
        VALUES ('detach-compliance-blocked', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"detach-filing"}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected a fresh Peerly claim to block native dispatch';
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS conflict_detail = PG_EXCEPTION_DETAIL;
        ASSERT conflict_detail = 'COMPAT_PEERLY_SUBMISSION';
    END;
    UPDATE tcr_compliance SET peerly_submission_started_at = test_time - INTERVAL '6 minutes' WHERE id = 'detach-filing';
    INSERT INTO agent_run (id, organization_slug, agent_name, status, input, manifest, shape_hash, created_at, updated_at)
    VALUES ('detach-native-early', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"detach-filing"}', '{}', '', test_time, test_time);
    ASSERT (SELECT agentic_run_id = 'detach-filing-pmf' FROM tcr_compliance WHERE id = 'detach-filing');
    INSERT INTO agent_run (id, organization_slug, agent_name, status, input, manifest, shape_hash, created_at, updated_at)
    VALUES ('detach-native-next', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"detach-filing"}', '{}', '', test_time + INTERVAL '1 minute', test_time);
    INSERT INTO agent_run (id, organization_slug, agent_name, status, input, manifest, shape_hash, created_at, updated_at)
    VALUES ('detach-native-stale', org, 'compliance_setup', 'queued', '{"tcrComplianceId":"detach-filing"}', '{}', '', test_time, test_time);
    ASSERT (SELECT agentic_run_id = 'detach-native-next' FROM tcr_compliance WHERE id = 'detach-filing');
    UPDATE campaign SET is_pro = false WHERE id = test_campaign_id;
    UPDATE agent_run SET status = 'failed' WHERE id = 'detach-native-stale';
    ASSERT (SELECT kickoff_sent_at = test_time FROM tcr_compliance WHERE id = 'detach-filing');
    UPDATE agent_run SET status = 'failed' WHERE id = 'detach-native-next';
    ASSERT (SELECT kickoff_sent_at IS NULL FROM tcr_compliance WHERE id = 'detach-filing');

    DELETE FROM organization WHERE slug = org;
    ASSERT NOT EXISTS (SELECT 1 FROM elected_office WHERE id = 'detach-office');
    ASSERT NOT EXISTS (SELECT 1 FROM ordinance_code_record WHERE id = 'detach-ordinance');
END;
$$;

ROLLBACK;
