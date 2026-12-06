-- A writer that predates the ordering stamp can change the run a briefing
-- names without clearing its old stamp. Reconcile both empty and stale stamps
-- from the run links, preserving the later one on rows that name both engines.
UPDATE "meeting_briefing" mb
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "meeting_briefing" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE mb."id" = src."id"
  AND mb."agent_run_id" IS NOT DISTINCT FROM src."agent_run_id"
  AND mb."experiment_run_id" IS NOT DISTINCT FROM src."experiment_run_id"
  AND GREATEST(ar."created_at", er."created_at") IS NOT NULL
  AND mb."source_run_created_at" IS DISTINCT FROM
    GREATEST(ar."created_at", er."created_at");
