BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-archive';
    test_time CONSTANT TIMESTAMP(3) := now();
    owner_id INTEGER;
    test_campaign_id INTEGER;
    reader NAME;
BEGIN
    FOREACH reader IN ARRAY ARRAY['databricks_federation', 'databricks_lakeflow']::name[] LOOP
        ASSERT NOT has_schema_privilege(reader, 'staff_agent_history', 'USAGE');
        ASSERT NOT has_any_column_privilege(reader, 'staff_agent_history.archived_run', 'SELECT');
    END LOOP;
    ASSERT NOT EXISTS (SELECT 1 FROM pg_publication_tables
        WHERE schemaname = 'staff_agent_history');

    INSERT INTO "user" (email, updated_at, clerk_id) VALUES ('legacy-archive@example.invalid', test_time, 'user_legacy_archive')
    RETURNING id INTO owner_id;
    INSERT INTO organization (slug, owner_id) VALUES (org, owner_id);
    INSERT INTO staff_agent_history.archived_run (
        run_id, organization_slug, experiment_type, status, dispatch_generation,
        priority, params, artifact_bucket, artifact_key, resume_attempts, created_at, updated_at
    ) VALUES ('archived-run', org, 'compliance_setup', 'FAILED', 'legacy', 'HIGH', '{}',
        'retained-artifacts', 'compliance_setup/archived-run/artifact.json', 3, test_time, test_time);
    ASSERT NOT EXISTS (SELECT 1 FROM agent_run WHERE id = 'archived-run');

    INSERT INTO campaign (slug, organization_slug, user_id, updated_at)
    VALUES (org, org, owner_id, test_time) RETURNING id INTO test_campaign_id;
    INSERT INTO elected_office (id, organization_slug, user_id, updated_at)
    VALUES ('archive-office', org, owner_id, test_time);
    INSERT INTO user_agenda_upload (id, elected_office_id, meeting_date, source, uploaded_by_user_id, updated_at)
    VALUES ('archive-upload', 'archive-office', DATE '2099-01-01', 'URL', owner_id, test_time);
    INSERT INTO tcr_compliance (id, campaign_id, ein, email, committee_name, filing_url,
        website_domain, "postalAddress", phone, office_level, updated_at)
    VALUES ('archive-filing', test_campaign_id, '', '', '', '', '', '', '', 'local', test_time);
    INSERT INTO organization_legacy_agent_coverage (organization_slug, top_community_issues_completed_at)
    VALUES (org, test_time);
    INSERT INTO campaign_legacy_compliance_completion (campaign_id, run_id, run_created_at)
    VALUES (test_campaign_id, 'historical-compliance', test_time);
    INSERT INTO tcr_compliance_legacy_agentic_run (filing_id, run_id, run_created_at, completed)
    VALUES ('archive-filing', 'archived-run', test_time, false);
    INSERT INTO user_agenda_upload_legacy_briefing_run (upload_id, run_id, failed)
    VALUES ('archive-upload', 'historical-briefing', true);

    DELETE FROM organization WHERE slug = org;
    ASSERT NOT EXISTS (SELECT 1 FROM staff_agent_history.archived_run WHERE run_id = 'archived-run');
    ASSERT NOT EXISTS (SELECT 1 FROM organization_legacy_agent_coverage WHERE organization_slug = org);
    ASSERT NOT EXISTS (SELECT 1 FROM campaign_legacy_compliance_completion WHERE campaign_id = test_campaign_id);
    ASSERT NOT EXISTS (SELECT 1 FROM tcr_compliance_legacy_agentic_run WHERE filing_id = 'archive-filing');
    ASSERT NOT EXISTS (SELECT 1 FROM user_agenda_upload_legacy_briefing_run WHERE upload_id = 'archive-upload');
END;
$$;

ROLLBACK;
