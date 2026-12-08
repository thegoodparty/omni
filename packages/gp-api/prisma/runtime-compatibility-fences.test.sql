BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL app.compat_dispatch = 'off';
SET LOCAL app.opponent_replacement = 'off';
SET LOCAL app.allow_manual_opponent_delete = 'off';

DO $$
DECLARE
    org CONSTANT TEXT := 'runtime-compat-fence-test';
    test_time CONSTANT TIMESTAMP(3) := now();
    owner_id INTEGER;
    test_campaign_id INTEGER;
    test_strategy_id INTEGER;
    run_type TEXT;
    run_column TEXT;
    stamp_column TEXT;
    table_name TEXT;
    stored_runs TEXT[];
    deleted_count BIGINT;
    native_status "AgentRunStatus";
    reader NAME;
BEGIN
    INSERT INTO "user" ("email", "updated_at") VALUES ('runtime-compat-fence@example.invalid', test_time)
    RETURNING "id" INTO owner_id;
    INSERT INTO "organization" ("slug", "owner_id") VALUES (org, owner_id);
    INSERT INTO "campaign" ("slug", "organization_slug", "user_id", "updated_at")
    VALUES (org, org, owner_id, test_time) RETURNING "id" INTO test_campaign_id;
    INSERT INTO "campaign_strategy" ("campaign_id", "race_id", "updated_at")
    VALUES (test_campaign_id, 'race', test_time) RETURNING "id" INTO test_strategy_id;

    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "incumbent")
    VALUES (test_strategy_id, 'Unproven manual', 'Independent', false);
    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation", "generated", "source_run_id")
    VALUES (test_strategy_id, 'Explicit compat', 'Unknown', true, 'fence-opposition');
    DELETE FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = test_strategy_id;
    ASSERT (SELECT array_agg("full_name" ORDER BY "full_name") FROM "campaign_strategy_opponent"
        WHERE "campaign_strategy_id" = test_strategy_id) = ARRAY['Explicit compat', 'Unproven manual'];
    ASSERT current_setting('app.opponent_replacement', true) = 'on';
    INSERT INTO "campaign_strategy_opponent" ("campaign_strategy_id", "full_name", "party_affiliation")
    VALUES (test_strategy_id, 'Legacy replacement', 'Unknown');
    ASSERT (SELECT array_agg("full_name" ORDER BY "full_name") FROM "campaign_strategy_opponent"
        WHERE "campaign_strategy_id" = test_strategy_id AND "generated") = ARRAY['Explicit compat', 'Legacy replacement'];

    SET LOCAL app.compat_dispatch = 'on';
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at") VALUES
        ('fence-opposition', org, 'opposition_research', 'completed', '{"raceId":"race"}', '{}', '', test_time),
        ('fence-new-opposition', org, 'opposition_research', 'completed', '{"raceId":"race"}', '{}', '', test_time),
        ('fence-collection', org, 'race_opponent_collection', 'completed', '{}', '{}', '', test_time);
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "params", "updated_at") VALUES
        ('fence-opportunities', org, 'opportunities_and_challenges', 'COMPLETED', '{"race_id":"race"}', test_time),
        ('fence-summary', org, 'race_opponent_summary', 'COMPLETED', '{}', test_time),
        ('fence-pmf-top_community_issues', org, 'top_community_issues', 'SUPERSEDED', '{}', test_time),
        ('fence-pmf-trending_issues', org, 'trending_issues', 'SUPERSEDED', '{}', test_time),
        ('fence-pmf-tracker', org, 'campaign_tracker_tasks', 'SUPERSEDED', '{}', test_time);
    SET LOCAL app.compat_dispatch = 'off';
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "updated_at")
    VALUES ('fence-legacy-summary', org, 'race_opponent_summary', 'COMPLETED', test_time);
    INSERT INTO legacy_run_guard.protected_owner (run_id, organization_slug)
    VALUES ('fence-opportunities', org), ('fence-summary', org);

    FOREACH reader IN ARRAY ARRAY['databricks_federation', 'databricks_lakeflow']::name[] LOOP
        ASSERT NOT has_schema_privilege(reader, 'legacy_run_guard', 'USAGE');
        ASSERT NOT has_any_column_privilege(reader, 'legacy_run_guard.protected_owner', 'SELECT');
    END LOOP;
    ASSERT NOT EXISTS (SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'databricks_lakeflow' AND schemaname = 'legacy_run_guard');

    ALTER TABLE "experiment_run" RENAME TO "fixture_legacy_source";
    UPDATE "campaign_strategy"
    SET "opposition_run_id" = 'fence-opposition', "opposition_persisted_at" = test_time,
        "opportunities_run_id" = 'fence-opportunities', "opportunities_persisted_at" = test_time
    WHERE "id" = test_strategy_id;
    SET LOCAL app.compat_dispatch = 'off';

    FOR run_type, run_column, stamp_column IN
        SELECT * FROM (VALUES
            ('opposition_research', 'opposition_run_id', 'opposition_persisted_at'),
            ('opportunities_and_challenges', 'opportunities_run_id', 'opportunities_persisted_at')
        ) AS sections
    LOOP
        BEGIN
            INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
            VALUES ('fence-blocked-dispatch', org, run_type, 'queued', '{"raceId":"race"}', '{}', '', test_time);
            RAISE EXCEPTION 'Expected unmarked dispatch over a published % to be rejected', run_type;
        EXCEPTION WHEN unique_violation THEN
            ASSERT SQLERRM LIKE format('Compatibility dispatch rejected: %s%%publication%%', run_type);
        END;
        BEGIN
            EXECUTE format('UPDATE campaign_strategy SET %I = NULL WHERE id = $1', run_column) USING test_strategy_id;
            RAISE EXCEPTION 'Expected a legacy relink over a published % to be rejected', run_type;
        EXCEPTION WHEN unique_violation THEN
            ASSERT SQLERRM LIKE format('Compatibility update rejected: %s%%publication%%', run_type);
        END;
        BEGIN
            EXECUTE format('UPDATE campaign_strategy SET %I = NULL WHERE id = $1', stamp_column) USING test_strategy_id;
            RAISE EXCEPTION 'Expected legacy persistence over a published % to be rejected', run_type;
        EXCEPTION WHEN unique_violation THEN
            ASSERT SQLERRM LIKE format('Compatibility update rejected: %s%%publication%%', run_type);
        END;
    END LOOP;

    SET LOCAL app.compat_dispatch = 'on';
    UPDATE "campaign_strategy" SET "opposition_run_id" = 'fence-new-opposition',
        "opportunities_run_id" = 'fence-legacy-summary',
        "opposition_persisted_at" = NULL, "opportunities_persisted_at" = test_time
    WHERE "id" = test_strategy_id;
    SET LOCAL app.compat_dispatch = 'off';
    UPDATE "campaign_strategy" SET "opposition_run_id" = NULL, "opportunities_run_id" = NULL,
        "opposition_regeneration_claimed_at" = test_time, "opportunities_regeneration_claimed_at" = test_time
    WHERE "id" = test_strategy_id;
    ASSERT (SELECT "opposition_run_id" IS NULL AND "opportunities_run_id" IS NULL FROM "campaign_strategy" WHERE "id" = test_strategy_id);

    INSERT INTO "race_opponent" ("campaign_id", "opponent_name", "source_type", "content", "run_id") VALUES
        (test_campaign_id, 'Native', 'campaign_plan_db', '{}', 'fence-collection'),
        (test_campaign_id, 'Historical', 'campaign_plan_db', '{}', 'fence-summary'),
        (test_campaign_id, 'Legacy', 'campaign_plan_db', '{}', 'fence-legacy-summary');
    INSERT INTO "race_opponent_summary" ("campaign_id", "opponent_name", "sections", "updated_at", "run_id") VALUES
        (test_campaign_id, 'Native', '{}', test_time, 'fence-collection'),
        (test_campaign_id, 'Historical', '{}', test_time, 'fence-summary'),
        (test_campaign_id, 'Legacy', '{}', test_time, 'fence-legacy-summary');
    INSERT INTO "race_opponent_field_analysis" ("campaign_id", "sections", "updated_at", "run_id")
    VALUES (test_campaign_id, '{}', test_time, 'fence-summary');
    INSERT INTO "race_opponent_standout_action" ("campaign_id", "order", "title", "body", "sms_message", "issue", "updated_at", "run_id") VALUES
        (test_campaign_id, 1, '', '', '', '', test_time, 'fence-collection'),
        (test_campaign_id, 2, '', '', '', '', test_time, 'fence-summary'),
        (test_campaign_id, 3, '', '', '', '', test_time, 'fence-legacy-summary');

    FOR table_name IN SELECT unnest(ARRAY['race_opponent', 'race_opponent_summary', 'race_opponent_field_analysis', 'race_opponent_standout_action']) LOOP
        EXECUTE format('DELETE FROM %I WHERE campaign_id = $1', table_name) USING test_campaign_id;
        EXECUTE format('SELECT array_agg(run_id ORDER BY run_id) FROM %I WHERE campaign_id = $1', table_name)
        INTO stored_runs USING test_campaign_id;
        IF table_name = 'race_opponent_field_analysis' THEN
            ASSERT stored_runs = ARRAY['fence-summary'];
        ELSE
            ASSERT stored_runs = ARRAY['fence-collection', 'fence-summary'];
            SET LOCAL app.compat_dispatch = 'on';
            EXECUTE format('DELETE FROM %I WHERE campaign_id = $1 AND run_id = $2', table_name)
            USING test_campaign_id, 'fence-collection';
            GET DIAGNOSTICS deleted_count = ROW_COUNT;
            ASSERT deleted_count = 1;
            SET LOCAL app.compat_dispatch = 'off';
        END IF;
    END LOOP;

    FOR run_type IN SELECT unnest(ARRAY['top_community_issues', 'trending_issues']) LOOP
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('fence-native-' || run_type, org, run_type, 'queued', '{}', '{}', '', test_time);
        ASSERT EXISTS (
            SELECT 1 FROM pg_locks
            WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND granted AND objsubid = 1
              AND objid::BIGINT = (hashtext('community-issue:' || org || ':' || run_type)::BIGINT & 4294967295)
        );
        FOR native_status IN SELECT unnest(ARRAY['queued', 'running']::"AgentRunStatus"[]) LOOP
            UPDATE "agent_run" SET "status" = native_status WHERE "id" = 'fence-native-' || run_type;
            BEGIN
                INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
                VALUES ('fence-blocked-native', org, run_type, 'queued', '{}', '{}', '', test_time);
                RAISE EXCEPTION 'Expected native % dispatch to reject % native run', run_type, native_status;
            EXCEPTION WHEN unique_violation THEN
                ASSERT SQLERRM LIKE format('Compatibility dispatch rejected: %s%%blocking run%%', run_type);
            END;
        END LOOP;
    END LOOP;

    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('fence-native-tracker', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time);
    UPDATE "agent_run" SET "status" = 'completed' WHERE "id" = 'fence-native-tracker';
    DELETE FROM "agent_run" WHERE "id" = 'fence-native-tracker';
    BEGIN
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('fence-blocked-tracker', org, 'campaign_tracker_tasks', 'queued', '{}', '{}', '', test_time);
        RAISE EXCEPTION 'Expected saved tracker coverage to block native dispatch';
    EXCEPTION WHEN unique_violation THEN
        ASSERT SQLERRM LIKE 'Compatibility dispatch rejected: campaign_tracker_tasks already covers%';
    END;

    INSERT INTO "race_opponent" ("campaign_id", "opponent_name", "source_type", "content", "run_id")
    VALUES (test_campaign_id, 'Cascade', 'campaign_plan_db', '{}', 'fence-collection');
    DELETE FROM "campaign" WHERE "id" = test_campaign_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = test_strategy_id);
    ASSERT NOT EXISTS (SELECT 1 FROM "race_opponent" WHERE "campaign_id" = test_campaign_id);
    ASSERT NOT EXISTS (SELECT 1 FROM "race_opponent_summary" WHERE "campaign_id" = test_campaign_id);
    ASSERT NOT EXISTS (SELECT 1 FROM "race_opponent_field_analysis" WHERE "campaign_id" = test_campaign_id);
    ASSERT NOT EXISTS (SELECT 1 FROM "race_opponent_standout_action" WHERE "campaign_id" = test_campaign_id);
    DELETE FROM "organization" WHERE "slug" = org;
    ASSERT NOT EXISTS (SELECT 1 FROM legacy_run_guard.protected_owner WHERE organization_slug = org);
END;
$$;

ROLLBACK;

\ir legacy-run-detachment.test.sql
