-- The archived params and S3 pointers must not enter the public CDC publication
-- or inherit the federation SELECT grants on that schema.
CREATE SCHEMA IF NOT EXISTS staff_agent_history;

CREATE TABLE IF NOT EXISTS staff_agent_history.archived_run (
    run_id TEXT PRIMARY KEY,
    organization_slug TEXT NOT NULL,
    experiment_type TEXT NOT NULL,
    status TEXT NOT NULL,
    dispatch_generation TEXT NOT NULL,
    priority TEXT NOT NULL,
    params JSONB NOT NULL,
    artifact_bucket TEXT,
    artifact_key TEXT,
    duration_seconds DOUBLE PRECISION,
    cost_usd DOUBLE PRECISION,
    error TEXT,
    stage TEXT,
    data_quality TEXT,
    resume_scheduled_for TIMESTAMP(3),
    resume_attempts INTEGER NOT NULL,
    created_at TIMESTAMP(3) NOT NULL,
    updated_at TIMESTAMP(3) NOT NULL
);

-- Prisma can reset public in a shadow database without resetting this schema.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'staff_agent_history.archived_run'::regclass
            AND conname = 'archived_run_organization_slug_fkey'
    ) THEN
        ALTER TABLE staff_agent_history.archived_run
            ADD CONSTRAINT archived_run_organization_slug_fkey
            FOREIGN KEY (organization_slug) REFERENCES public.organization(slug) ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS archived_run_created_at_run_id_idx
    ON staff_agent_history.archived_run (created_at DESC, run_id DESC);
CREATE INDEX IF NOT EXISTS archived_run_organization_slug_created_at_idx
    ON staff_agent_history.archived_run (organization_slug, created_at DESC, run_id DESC);
CREATE INDEX IF NOT EXISTS archived_run_experiment_type_status_created_at_idx
    ON staff_agent_history.archived_run (experiment_type, status, created_at DESC, run_id DESC);

REVOKE ALL ON SCHEMA staff_agent_history FROM PUBLIC, databricks_federation, databricks_lakeflow;
REVOKE ALL ON TABLE staff_agent_history.archived_run FROM PUBLIC, databricks_federation, databricks_lakeflow;

CREATE TABLE public.organization_legacy_agent_coverage (
    organization_slug TEXT NOT NULL,
    top_community_issues_completed_at TIMESTAMP(3),
    trending_issues_completed_at TIMESTAMP(3),
    ordinance_completed_at TIMESTAMP(3),
    ordinance_failed_at TIMESTAMP(3),
    CONSTRAINT organization_legacy_agent_coverage_pkey PRIMARY KEY (organization_slug),
    CONSTRAINT organization_legacy_agent_coverage_organization_slug_fkey
        FOREIGN KEY (organization_slug) REFERENCES public.organization(slug) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE public.campaign_legacy_compliance_completion (
    campaign_id INTEGER NOT NULL,
    run_id TEXT NOT NULL,
    run_created_at TIMESTAMP(3) NOT NULL,
    CONSTRAINT campaign_legacy_compliance_completion_pkey PRIMARY KEY (campaign_id),
    CONSTRAINT campaign_legacy_compliance_completion_campaign_id_fkey
        FOREIGN KEY (campaign_id) REFERENCES public.campaign(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE public.user_agenda_upload_legacy_briefing_run (
    upload_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    failed BOOLEAN NOT NULL,
    CONSTRAINT user_agenda_upload_legacy_briefing_run_pkey PRIMARY KEY (upload_id),
    CONSTRAINT user_agenda_upload_legacy_briefing_run_upload_id_fkey
        FOREIGN KEY (upload_id) REFERENCES public.user_agenda_upload(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE public.tcr_compliance_legacy_agentic_run (
    filing_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    run_created_at TIMESTAMP(3) NOT NULL,
    completed BOOLEAN NOT NULL,
    CONSTRAINT tcr_compliance_legacy_agentic_run_pkey PRIMARY KEY (filing_id),
    CONSTRAINT tcr_compliance_legacy_agentic_run_filing_id_fkey
        FOREIGN KEY (filing_id) REFERENCES public.tcr_compliance(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE OR REPLACE FUNCTION staff_agent_history.preserve_legacy_runs() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.deploy_backfill WHERE name = '2026-12-07-legacy-run-preservation') THEN
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.experiment_run
        WHERE status::text IN ('QUEUED', 'RUNNING', 'AWAITING_RESUME')
    ) THEN
        RAISE EXCEPTION 'Cannot preserve legacy run history while PMF runs are active';
    END IF;

    INSERT INTO staff_agent_history.archived_run (
        run_id, organization_slug, experiment_type, status, dispatch_generation,
        priority, params, artifact_bucket, artifact_key, duration_seconds, cost_usd,
        error, stage, data_quality, resume_scheduled_for, resume_attempts, created_at, updated_at
    )
    SELECT run_id, organization_slug, experiment_type, status::text, dispatch_generation,
        priority, params, artifact_bucket, artifact_key, duration_seconds, cost_usd,
        error, stage, data_quality, resume_scheduled_for, resume_attempts, created_at, updated_at
    FROM public.experiment_run;

    INSERT INTO public.organization_legacy_agent_coverage (
        organization_slug, top_community_issues_completed_at, trending_issues_completed_at,
        ordinance_completed_at, ordinance_failed_at
    )
    SELECT organization_slug,
        max(updated_at) FILTER (WHERE experiment_type = 'top_community_issues'),
        max(updated_at) FILTER (WHERE experiment_type = 'trending_issues'),
        max(updated_at) FILTER (WHERE experiment_type = 'find_existing_ordinances' AND status = 'COMPLETED'),
        max(updated_at) FILTER (WHERE experiment_type = 'find_existing_ordinances' AND status = 'FAILED')
    FROM staff_agent_history.archived_run
    WHERE (experiment_type IN ('top_community_issues', 'trending_issues') AND status = 'COMPLETED')
        OR (experiment_type = 'find_existing_ordinances' AND status IN ('COMPLETED', 'FAILED'))
    GROUP BY organization_slug;

    INSERT INTO public.user_agenda_upload_legacy_briefing_run (upload_id, run_id, failed)
    SELECT upload.id, run.run_id, (run.experiment_type = 'meeting_briefing' AND run.status = 'FAILED')
    FROM public.user_agenda_upload upload
    JOIN staff_agent_history.archived_run run ON run.run_id = upload.experiment_run_id
    WHERE upload.agent_run_id IS NULL;

    INSERT INTO public.campaign_legacy_compliance_completion (campaign_id, run_id, run_created_at)
    SELECT DISTINCT ON (campaign.id) campaign.id, run.run_id, run.created_at
    FROM staff_agent_history.archived_run run
    JOIN public.campaign campaign ON campaign.organization_slug = run.organization_slug
        AND to_jsonb(campaign.id) IN (run.params -> 'campaign_id', run.params -> 'campaignId')
    WHERE run.experiment_type = 'compliance_setup' AND run.status = 'COMPLETED'
    ORDER BY campaign.id, run.created_at DESC, run.run_id DESC;

    INSERT INTO public.tcr_compliance_legacy_agentic_run (filing_id, run_id, run_created_at, completed)
    SELECT filing.id, run.run_id, run.created_at, run.status = 'COMPLETED'
    FROM public.tcr_compliance filing
    JOIN public.campaign campaign ON campaign.id = filing.campaign_id
    JOIN staff_agent_history.archived_run run ON run.run_id = filing.agentic_run_id
        AND run.organization_slug = campaign.organization_slug
        AND to_jsonb(campaign.id) IN (run.params -> 'campaign_id', run.params -> 'campaignId')
    WHERE run.experiment_type = 'compliance_setup';

    INSERT INTO public.deploy_backfill (name) VALUES ('2026-12-07-legacy-run-preservation');
END;
$$;

REVOKE ALL ON FUNCTION staff_agent_history.preserve_legacy_runs() FROM PUBLIC, databricks_federation, databricks_lakeflow;
