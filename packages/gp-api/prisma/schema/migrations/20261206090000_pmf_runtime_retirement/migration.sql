-- The retired engine's runtime is gone, and several product rows were still
-- reading it.
--
-- `ordinance_code_record` keeps the producing run's start beside its other
-- provenance so the older-run guard compares run-to-run, the same way
-- `meeting_briefing.source_run_created_at` does. It is nullable: a record
-- written before this migration whose producing run has already been pruned has
-- nothing truthful to hold, and the guard simply allows the next write.
--
-- `meeting_briefing.source_run_created_at` is what orders two runs on one slot.
-- The column is nullable and a row the retired engine wrote never had it, so a
-- row still null would fall back to reading the run it names. This backfill
-- settles those rows before that fallback goes, so ordering is entirely on the
-- row.
--
-- Both backfills take the later of the two run tables, because a row can name
-- both after a roll-forward.
--
-- The last statement settles research rows the retired engine left in
-- progress. A `race_opponent_research` row is bound to the run it names, and
-- only `onArtifact` marks it completed; with no engine left to finish a run
-- that lives in `experiment_run`, the row would poll `running` forever and the
-- opponent gate would 403 with no way out. No run of the retired engine can
-- produce an artifact any more, so those rows are failed, which is what the
-- page renders as a retryable state.

-- AlterTable
ALTER TABLE "ordinance_code_record" ADD COLUMN "source_run_created_at" TIMESTAMP(3);

-- Backfill from whichever run table the record names.
UPDATE "ordinance_code_record" ocr
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "ordinance_code_record" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE ocr."id" = src."id"
  AND GREATEST(ar."created_at", er."created_at") IS NOT NULL;

-- Backfill the briefing slot's ordering input for rows still missing it.
UPDATE "meeting_briefing" mb
SET "source_run_created_at" = GREATEST(ar."created_at", er."created_at")
FROM "meeting_briefing" src
LEFT JOIN "agent_run" ar ON ar."id" = src."agent_run_id"
LEFT JOIN "experiment_run" er ON er."run_id" = src."experiment_run_id"
WHERE mb."id" = src."id"
  AND mb."source_run_created_at" IS NULL
  AND GREATEST(ar."created_at", er."created_at") IS NOT NULL;

-- Settle the rows no engine can finish.
UPDATE "race_opponent_research" ror
SET "status" = 'failed',
    "updated_at" = CURRENT_TIMESTAMP
WHERE ror."status" IN ('queued', 'running')
  AND ror."run_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "experiment_run" er WHERE er."run_id" = ror."run_id"
  );
