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
    pmf_status "ExperimentRunStatus";
    native_status "AgentRunStatus";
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
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
    VALUES ('fence-opposition', org, 'opposition_research', 'completed', '{"raceId":"race"}', '{}', '', test_time);
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "params", "updated_at")
    VALUES ('fence-opportunities', org, 'opportunities_and_challenges', 'COMPLETED', '{"race_id":"race"}', test_time);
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
            INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "params", "updated_at")
            VALUES ('fence-blocked-dispatch', org, run_type, '{"race_id":"race"}', test_time);
            RAISE EXCEPTION 'Expected legacy dispatch over a published % to be rejected', run_type;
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
    INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at") VALUES
        ('fence-new-opposition', org, 'opposition_research', 'completed', '{"raceId":"race"}', '{}', '', test_time),
        ('fence-collection', org, 'race_opponent_collection', 'completed', '{}', '{}', '', test_time);
    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "updated_at")
    VALUES ('fence-summary', org, 'race_opponent_summary', 'COMPLETED', test_time);
    UPDATE "campaign_strategy" SET "opposition_run_id" = 'fence-new-opposition',
        "opposition_persisted_at" = NULL, "opportunities_persisted_at" = NULL
    WHERE "id" = test_strategy_id;
    SET LOCAL app.compat_dispatch = 'off';
    UPDATE "campaign_strategy" SET "opposition_run_id" = NULL, "opportunities_run_id" = NULL,
        "opposition_regeneration_claimed_at" = test_time, "opportunities_regeneration_claimed_at" = test_time
    WHERE "id" = test_strategy_id;
    ASSERT (SELECT "opposition_run_id" IS NULL AND "opportunities_run_id" IS NULL FROM "campaign_strategy" WHERE "id" = test_strategy_id);

    INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "updated_at")
    VALUES ('fence-legacy-summary', org, 'race_opponent_summary', 'COMPLETED', test_time);
    INSERT INTO "race_opponent" ("campaign_id", "opponent_name", "source_type", "content", "run_id") VALUES
        (test_campaign_id, 'Compat', 'campaign_plan_db', '{}', 'fence-collection'),
        (test_campaign_id, 'Legacy', 'campaign_plan_db', '{}', NULL);
    INSERT INTO "race_opponent_summary" ("campaign_id", "opponent_name", "sections", "updated_at", "run_id") VALUES
        (test_campaign_id, 'Compat', '{}', test_time, 'fence-summary'),
        (test_campaign_id, 'Legacy', '{}', test_time, 'fence-legacy-summary');
    INSERT INTO "race_opponent_field_analysis" ("campaign_id", "sections", "updated_at", "run_id")
    VALUES (test_campaign_id, '{}', test_time, 'fence-summary');
    INSERT INTO "race_opponent_standout_action" ("campaign_id", "order", "title", "body", "sms_message", "issue", "updated_at", "run_id") VALUES
        (test_campaign_id, 1, '', '', '', '', test_time, 'fence-summary'),
        (test_campaign_id, 2, '', '', '', '', test_time, 'fence-legacy-summary');

    FOR table_name IN SELECT unnest(ARRAY['race_opponent', 'race_opponent_summary', 'race_opponent_field_analysis', 'race_opponent_standout_action']) LOOP
        EXECUTE format('DELETE FROM %I WHERE campaign_id = $1', table_name) USING test_campaign_id;
        EXECUTE format('SELECT array_agg(run_id) FROM %I WHERE campaign_id = $1', table_name) INTO stored_runs USING test_campaign_id;
        ASSERT stored_runs = ARRAY[CASE table_name WHEN 'race_opponent' THEN 'fence-collection' ELSE 'fence-summary' END];
        SET LOCAL app.compat_dispatch = 'on';
        EXECUTE format('DELETE FROM %I WHERE campaign_id = $1', table_name) USING test_campaign_id;
        GET DIAGNOSTICS deleted_count = ROW_COUNT;
        ASSERT deleted_count = 1;
        SET LOCAL app.compat_dispatch = 'off';
    END LOOP;

    FOR run_type IN SELECT unnest(ARRAY['top_community_issues', 'trending_issues']) LOOP
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "status", "updated_at")
        VALUES ('fence-pmf-' || run_type, org, run_type, 'QUEUED', test_time);
        ASSERT EXISTS (
            SELECT 1 FROM pg_locks
            WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND granted AND objsubid = 1
              AND objid::BIGINT = (hashtext('community-issue:' || org || ':' || run_type)::BIGINT & 4294967295)
        );
        FOR pmf_status IN SELECT unnest(ARRAY['QUEUED', 'RUNNING', 'AWAITING_RESUME', 'SUPERSEDED']::"ExperimentRunStatus"[]) LOOP
            UPDATE "experiment_run" SET "status" = pmf_status WHERE "run_id" = 'fence-pmf-' || run_type;
            BEGIN
                INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
                VALUES ('fence-blocked-native', org, run_type, 'queued', '{}', '{}', '', test_time);
                RAISE EXCEPTION 'Expected legacy native % dispatch to reject % PMF run', run_type, pmf_status;
            EXCEPTION WHEN unique_violation THEN
                ASSERT SQLERRM LIKE format('Compatibility dispatch rejected: %s%%blocking run%%', run_type);
            END;
        END LOOP;
        UPDATE "experiment_run" SET "status" = 'COMPLETED' WHERE "run_id" = 'fence-pmf-' || run_type;
        INSERT INTO "agent_run" ("id", "organization_slug", "agent_name", "status", "input", "manifest", "shape_hash", "updated_at")
        VALUES ('fence-native-' || run_type, org, run_type, 'queued', '{}', '{}', '', test_time);
        FOR native_status IN SELECT unnest(ARRAY['queued', 'running']::"AgentRunStatus"[]) LOOP
            UPDATE "agent_run" SET "status" = native_status WHERE "id" = 'fence-native-' || run_type;
            BEGIN
                INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
                VALUES ('fence-blocked-pmf', org, run_type, test_time);
                RAISE EXCEPTION 'Expected legacy PMF % dispatch to reject % native run', run_type, native_status;
            EXCEPTION WHEN unique_violation THEN
                ASSERT SQLERRM LIKE format('Compatibility dispatch rejected: %s%%blocking run%%', run_type);
            END;
        END LOOP;
        SET LOCAL app.compat_dispatch = 'on';
        INSERT INTO "experiment_run" ("run_id", "organization_slug", "experiment_type", "updated_at")
        VALUES ('fence-compat-' || run_type, org, run_type, test_time);
        ASSERT "runtime_compat_is_compat_run"('fence-compat-' || run_type);
        SET LOCAL app.compat_dispatch = 'off';
    END LOOP;

    INSERT INTO "race_opponent" ("campaign_id", "opponent_name", "source_type", "content", "run_id")
    VALUES (test_campaign_id, 'Cascade', 'campaign_plan_db', '{}', 'fence-collection');
    DELETE FROM "campaign" WHERE "id" = test_campaign_id;
    ASSERT NOT EXISTS (SELECT 1 FROM "campaign_strategy_opponent" WHERE "campaign_strategy_id" = test_strategy_id);
    ASSERT NOT EXISTS (SELECT 1 FROM "race_opponent" WHERE "campaign_id" = test_campaign_id);
END;
$$;

ROLLBACK;
