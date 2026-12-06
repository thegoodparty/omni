UPDATE "campaign" c
SET "legacy_tracker_run_created_at" = tracker."created_at"
FROM (
    SELECT "organization_slug", MAX("created_at") AS "created_at"
    FROM "experiment_run"
    WHERE "experiment_type" = 'campaign_tracker_tasks' AND "status" = 'COMPLETED'
    GROUP BY "organization_slug"
) tracker
WHERE c."organization_slug" = tracker."organization_slug"
  AND (c."legacy_tracker_run_created_at" IS NULL OR c."legacy_tracker_run_created_at" < tracker."created_at");

-- The producing run can publish a briefing under a different meeting date.
UPDATE "user_agenda_upload" upload
SET "published_at" = briefing."updated_at",
    "published_meeting_date" = briefing."meeting_date"
FROM (
    SELECT DISTINCT ON (src."id")
        src."id", src."submission_id", src."agent_run_id", src."experiment_run_id",
        mb."updated_at", mb."meeting_date"
    FROM "user_agenda_upload" src
    JOIN "meeting_briefing" mb ON mb."elected_office_id" = src."elected_office_id"
    LEFT JOIN "agent_run" ar ON ar."id" = mb."agent_run_id"
    WHERE src."published_at" IS NULL
      AND (mb."agent_run_id" IS NOT NULL OR mb."experiment_run_id" IS NOT NULL)
      AND CASE WHEN ar."input" ->> 'submissionId' IS NOT NULL
          THEN src."submission_id" = ar."input" ->> 'submissionId'
          ELSE src."agent_run_id" IS NOT DISTINCT FROM mb."agent_run_id"
            AND src."experiment_run_id" IS NOT DISTINCT FROM mb."experiment_run_id"
      END
    ORDER BY src."id", mb."updated_at" DESC, mb."meeting_date" DESC
) briefing
WHERE upload."id" = briefing."id"
  AND upload."submission_id" IS NOT DISTINCT FROM briefing."submission_id"
  AND upload."agent_run_id" IS NOT DISTINCT FROM briefing."agent_run_id"
  AND upload."experiment_run_id" IS NOT DISTINCT FROM briefing."experiment_run_id"
  AND upload."published_at" IS NULL;

-- Old writers can change the linked run without changing the ordering stamp.
UPDATE "meeting_briefing" mb
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "meeting_briefing" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE mb."id" = src."id"
  AND mb."agent_run_id" IS NOT DISTINCT FROM src."agent_run_id"
  AND mb."experiment_run_id" IS NOT DISTINCT FROM src."experiment_run_id"
  AND GREATEST(ar."created_at", er."created_at") IS NOT NULL
  AND mb."source_run_created_at" IS DISTINCT FROM GREATEST(ar."created_at", er."created_at");

-- Do not replace a trigger stamp if its newer provenance has since been pruned.
UPDATE "ordinance_code_record" ocr
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "ordinance_code_record" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE ocr."id" = src."id"
  AND ocr."agent_run_id" IS NOT DISTINCT FROM src."agent_run_id"
  AND ocr."experiment_run_id" IS NOT DISTINCT FROM src."experiment_run_id"
  AND GREATEST(ar."created_at", er."created_at") IS NOT NULL
  AND ocr."source_run_created_at" IS NULL;

-- A completed empty collection has no result rows to prove it ran. This is a
-- snapshot for retirement; live PMF work remains untouched.
INSERT INTO "race_opponent_retired_outcome" AS outcome ("campaign_id", "discovery_run_id", "discovery_status")
SELECT c."id", discovery."run_id",
    CASE
        WHEN discovery."status" = 'COMPLETED' AND cs."opposition_persisted_at" IS NOT NULL THEN 'completed'
        WHEN discovery."status" IN ('COMPLETED', 'FAILED', 'SUPERSEDED') THEN 'failed'
    END::"RaceOpponentRetiredStatus"
FROM "campaign" c
JOIN "campaign_strategy" cs ON cs."campaign_id" = c."id"
JOIN "experiment_run" discovery
    ON discovery."run_id" = cs."opposition_run_id"
    AND discovery."organization_slug" = c."organization_slug"
    AND discovery."experiment_type" = 'opposition_research'
ON CONFLICT ("campaign_id") DO UPDATE SET
    "discovery_run_id" = EXCLUDED."discovery_run_id",
    "discovery_status" = EXCLUDED."discovery_status"
WHERE (EXCLUDED."discovery_status" IS NOT NULL OR outcome."discovery_status" IS NULL)
  AND (outcome."discovery_run_id", outcome."discovery_status")
      IS DISTINCT FROM (EXCLUDED."discovery_run_id", EXCLUDED."discovery_status");

INSERT INTO "race_opponent_retired_outcome" AS outcome ("campaign_id", "collection_started_at", "collection_status")
SELECT c."id", collection."created_at",
    CASE
        WHEN collection."status" = 'COMPLETED' THEN 'completed'
        WHEN collection."status" IN ('FAILED', 'SUPERSEDED') THEN 'failed'
    END::"RaceOpponentRetiredStatus"
FROM "campaign" c
JOIN LATERAL (
    SELECT er."status", er."created_at"
    FROM "experiment_run" er
    WHERE er."organization_slug" = c."organization_slug"
      AND er."experiment_type" = 'race_opponent_collection'
    ORDER BY er."created_at" DESC, er."run_id" DESC
    LIMIT 1
) collection ON true
ON CONFLICT ("campaign_id") DO UPDATE SET
    "collection_started_at" = EXCLUDED."collection_started_at",
    "collection_status" = EXCLUDED."collection_status"
WHERE (EXCLUDED."collection_status" IS NOT NULL OR outcome."collection_status" IS NULL)
  AND (outcome."collection_started_at", outcome."collection_status")
      IS DISTINCT FROM (EXCLUDED."collection_started_at", EXCLUDED."collection_status");

-- The input gives both engines' roster counts. Only a valid inline artifact
-- lets SQL stamp provenance: PMF artifacts still need the app's S3 backfill.
WITH runs AS (
    SELECT cs."id", cs."opposition_run_id", cs."opposition_persisted_at",
        COALESCE(ar."input", er."params") AS input,
        CASE WHEN jsonb_typeof(ar."artifact" -> 'opponents') = 'array'
             THEN ar."artifact" -> 'opponents' END AS opponents
    FROM "campaign_strategy" cs
    JOIN "campaign" c ON c."id" = cs."campaign_id"
    LEFT JOIN "agent_run" ar ON ar."id" = cs."opposition_run_id"
        AND ar."organization_slug" = c."organization_slug"
        AND ar."agent_name" = 'opposition_research'
    LEFT JOIN "experiment_run" er ON er."run_id" = cs."opposition_run_id"
        AND er."organization_slug" = c."organization_slug"
        AND er."experiment_type" = 'opposition_research'
        AND er."status" = 'COMPLETED'
        AND ar."id" IS NULL
    WHERE cs."opposition_persisted_at" IS NOT NULL
      AND cs."opposition_provenance_persisted_at" IS DISTINCT FROM cs."opposition_persisted_at"
      AND (ar."id" IS NOT NULL OR er."run_id" IS NOT NULL)
), counts AS (
    SELECT runs.*,
        CASE WHEN jsonb_typeof(roster.count) = 'number' THEN roster.count::numeric END AS candidate_count
    FROM runs
    CROSS JOIN LATERAL (
        SELECT COALESCE(
            input #> '{campaignStrategyContext,candidateCount}',
            input #> '{campaign_strategy_context,candidate_count}'
        ) AS count
    ) roster
), evidence AS (
    SELECT counts.*,
        CASE WHEN candidate_count BETWEEN 0 AND 2147483647 AND candidate_count = trunc(candidate_count)
             THEN candidate_count::integer END AS roster_size,
        opponents IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(opponents) AS artifact(opponent)
            WHERE jsonb_typeof(opponent -> 'full_name') IS DISTINCT FROM 'string'
               OR opponent ->> 'full_name' = ''
               OR jsonb_typeof(opponent -> 'party_affiliation') IS DISTINCT FROM 'string'
               OR COALESCE(jsonb_typeof(opponent -> 'incumbent'), '') NOT IN ('boolean', 'null')
        ) AS valid_artifact
    FROM counts
), claimed AS (
    UPDATE "campaign_strategy" cs
    SET "opposition_candidate_count" = e.roster_size,
        "opposition_provenance_persisted_at" =
            CASE WHEN e.valid_artifact AND e.roster_size IS NOT NULL THEN e."opposition_persisted_at" END
    FROM evidence e
    WHERE cs."id" = e."id"
      AND cs."opposition_run_id" = e."opposition_run_id"
      AND cs."opposition_persisted_at" = e."opposition_persisted_at"
      AND cs."opposition_provenance_persisted_at" IS DISTINCT FROM cs."opposition_persisted_at"
      AND (cs."opposition_candidate_count" IS DISTINCT FROM e.roster_size
        OR cs."opposition_provenance_persisted_at" IS NOT NULL
        OR (e.valid_artifact AND e.roster_size IS NOT NULL))
    RETURNING cs."id", cs."opposition_provenance_persisted_at", e.opponents
), generated AS (
    -- Manual opponents and ambiguous duplicates are not safe to replace.
    SELECT MIN(o."id") AS id
    FROM claimed c
    JOIN "campaign_strategy_opponent" o ON o."campaign_strategy_id" = c."id"
    WHERE c."opposition_provenance_persisted_at" IS NOT NULL
      AND o."created_at" <= c."opposition_provenance_persisted_at" + INTERVAL '5 seconds'
      AND o."ballotpedia_url" IS NULL AND o."website_url" IS NULL
      AND NOT (o."party_affiliation" = 'Unknown' AND o."incumbent" IS NULL)
      AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(c.opponents) AS artifact(opponent)
          WHERE o."full_name" = opponent ->> 'full_name'
            AND o."party_affiliation" = COALESCE(NULLIF(opponent ->> 'party_affiliation', ''), 'Unknown')
            AND to_jsonb(o."incumbent") IS NOT DISTINCT FROM NULLIF(opponent -> 'incumbent', 'null'::jsonb)
      )
    GROUP BY o."campaign_strategy_id", o."full_name", o."party_affiliation", o."incumbent"
    HAVING COUNT(*) = 1
)
UPDATE "campaign_strategy_opponent" o
SET "generated" = true
FROM generated g
WHERE o."id" = g.id AND NOT o."generated";
