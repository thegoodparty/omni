BEGIN;
SET LOCAL app.compat_dispatch = 'on';

WITH owners AS (
    INSERT INTO public."user" (email, updated_at)
    VALUES ('upgrade-first@example.invalid', now()), ('upgrade-second@example.invalid', now())
    RETURNING id, split_part(email, '@', 1) AS slug
)
INSERT INTO public.organization (slug, owner_id) SELECT slug, id FROM owners;

INSERT INTO public.campaign (slug, organization_slug, user_id, updated_at)
SELECT slug, slug, owner_id, now() FROM public.organization;

INSERT INTO public.experiment_run (run_id, organization_slug, experiment_type, status, params, artifact_bucket, artifact_key, updated_at)
SELECT run_id, org, kind, 'COMPLETED', '{"fixture":true}', 'retained-artifacts', run_id || '/artifact.json', now()
FROM (VALUES
    ('upgrade-first', 'compat-opposition', 'opposition_research'),
    ('upgrade-first', 'legacy-opportunities', 'opportunities_and_challenges'),
    ('upgrade-first', 'compat-opponent', 'race_opponent_collection'),
    ('upgrade-first', 'legacy-summary', 'race_opponent_summary'),
    ('upgrade-first', 'compat-field-analysis', 'race_opponent_summary'),
    ('upgrade-first', 'legacy-standout-action', 'race_opponent_actions'),
    ('upgrade-second', 'legacy-opposition', 'opposition_research'),
    ('upgrade-second', 'compat-opportunities', 'opportunities_and_challenges'),
    ('upgrade-second', 'legacy-opponent', 'race_opponent_collection'),
    ('upgrade-second', 'compat-summary', 'race_opponent_summary'),
    ('upgrade-second', 'legacy-field-analysis', 'race_opponent_summary'),
    ('upgrade-second', 'compat-standout-action', 'race_opponent_actions'),
    ('upgrade-second', 'compat-unbound', 'opposition_research'),
    ('upgrade-first', 'upgrade-briefing-run', 'meeting_briefing'),
    ('upgrade-first', 'upgrade-ordinance-run', 'find_existing_ordinances')
) AS runs(org, run_id, kind);
UPDATE public.experiment_run SET dispatch_generation = 'legacy' WHERE run_id LIKE 'legacy-%';

INSERT INTO public.agent_run (id, organization_slug, agent_name, status, manifest, shape_hash, input, updated_at)
VALUES ('native-only', 'upgrade-first', 'race_opponent_summary', 'completed', '{}', '', '{}', now());
INSERT INTO public.campaign_strategy (campaign_id, race_id, opposition_run_id, opportunities_run_id, updated_at)
SELECT id, slug, opposition, opportunities, now() FROM public.campaign
JOIN (VALUES ('upgrade-first', 'compat-opposition', 'legacy-opportunities'),
             ('upgrade-second', 'legacy-opposition', 'compat-opportunities')) AS runs(org, opposition, opportunities)
    ON runs.org = organization_slug;

INSERT INTO public.race_opponent (campaign_id, opponent_name, content, source_type, run_id)
SELECT id, run_id, '{}', 'campaign_plan_db', run_id FROM public.campaign
JOIN (VALUES ('upgrade-first', 'compat-opponent'), ('upgrade-second', 'legacy-opponent')) AS runs(org, run_id)
    ON runs.org = organization_slug;
INSERT INTO public.race_opponent_summary (campaign_id, opponent_name, sections, run_id, updated_at)
SELECT id, run_id, '{}', run_id, now() FROM public.campaign
JOIN (VALUES ('upgrade-first', 'legacy-summary'), ('upgrade-second', 'compat-summary'),
             ('upgrade-first', 'native-only')) AS runs(org, run_id)
    ON runs.org = organization_slug;
INSERT INTO public.race_opponent_field_analysis (campaign_id, sections, run_id, updated_at)
SELECT id, '{}', run_id, now() FROM public.campaign
JOIN (VALUES ('upgrade-first', 'compat-field-analysis'), ('upgrade-second', 'legacy-field-analysis')) AS runs(org, run_id)
    ON runs.org = organization_slug;
INSERT INTO public.race_opponent_standout_action (campaign_id, "order", title, body, sms_message, issue, run_id, updated_at)
SELECT id, 1, '', '', '', '', run_id, now() FROM public.campaign
JOIN (VALUES ('upgrade-first', 'legacy-standout-action'), ('upgrade-second', 'compat-standout-action')) AS runs(org, run_id)
    ON runs.org = organization_slug;

INSERT INTO public.elected_office (id, organization_slug, user_id, updated_at)
SELECT 'upgrade-office', slug, owner_id, now() FROM public.organization WHERE slug = 'upgrade-first';
INSERT INTO public.user_agenda_upload (id, elected_office_id, meeting_date, source, uploaded_by_user_id, experiment_run_id, updated_at)
SELECT 'upgrade-upload', 'upgrade-office', DATE '2099-01-01', 'URL', owner_id, 'upgrade-briefing-run', now()
FROM public.organization WHERE slug = 'upgrade-first';
INSERT INTO public.meeting_briefing (id, elected_office_id, meeting_date, meeting_time, meeting_timezone, experiment_run_id, updated_at)
VALUES ('upgrade-briefing', 'upgrade-office', DATE '2099-01-01', '19:00', 'UTC', 'upgrade-briefing-run', now());
INSERT INTO public.meeting_resource_location (id, elected_office_id, type, description, experiment_run_id, updated_at)
VALUES ('upgrade-location', 'upgrade-office', 'AGENDA', 'Location', 'upgrade-briefing-run', now());
INSERT INTO public.ordinance_code_record (
    id, organization_slug, code_found, data_quality, confidence, place, state, verified_evidence,
    experiment_run_id, artifact_bucket, artifact_key, toc_source_run_id, verified_at, updated_at
) VALUES ('upgrade-ordinance', 'upgrade-first', true, 'OK', 'HIGH', 'City', 'CA', 'Evidence',
    'upgrade-ordinance-run', 'retained-artifacts', 'upgrade-ordinance-run/artifact.json', 'upgrade-ordinance-run', now(), now());

COMMIT;
