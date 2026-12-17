-- The nightly case scout's state, moved out of the case-scout-<env> S3
-- bucket into gp-api's own database. One row per UTC night in case_scout_night
-- (its existence claims the night, replacing claims/<runId>), one row per
-- session in case_scout_session (its score and its ledger line, replacing
-- scores/<sessionId>.json and ledger/<yyyy-mm>.jsonl).

-- CreateEnum
CREATE TYPE "CaseScoutScoreStatus" AS ENUM ('scored', 'failed', 'spendCapped');

-- CreateEnum
CREATE TYPE "CaseScoutOutcome" AS ENUM ('proposed', 'covered', 'needsSetup', 'gated', 'capped', 'spendCapped', 'listFull', 'heldForDate', 'suppressed', 'error', 'merged', 'rejected');

-- CreateTable
CREATE TABLE "case_scout_night" (
    "run_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "manifest" JSONB,
    "bundle" JSONB,
    "record" JSONB,
    "handoff" TEXT,
    "delivered_at" TIMESTAMP(3),
    "delivery_status" INTEGER,
    "marker_updated_at" TIMESTAMP(3),
    "marker_last_session_start" TEXT,
    "marker_processed_session_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "case_scout_night_pkey" PRIMARY KEY ("run_id")
);

-- CreateTable
CREATE TABLE "case_scout_session" (
    "run_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "score_status" "CaseScoutScoreStatus",
    "severity" INTEGER,
    "score_error" TEXT,
    "cost_usd" DOUBLE PRECISION,
    "measured_cost_usd" DOUBLE PRECISION,
    "conversation_id" TEXT,
    "scope" TEXT,
    "outcome" "CaseScoutOutcome",
    "case_id" TEXT,
    "covered_by" TEXT,
    "needs_setup" TEXT,
    "gate_failures" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "failure_summary" TEXT NOT NULL DEFAULT '',
    "decided_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "case_scout_session_pkey" PRIMARY KEY ("run_id","session_id")
);

-- CreateIndex
CREATE INDEX "case_scout_night_marker_updated_at_idx" ON "case_scout_night"("marker_updated_at");

-- CreateIndex
CREATE INDEX "case_scout_session_outcome_decided_at_idx" ON "case_scout_session"("outcome", "decided_at");

-- CreateIndex
CREATE INDEX "case_scout_session_conversation_id_scope_outcome_idx" ON "case_scout_session"("conversation_id", "scope", "outcome");

-- CreateIndex
CREATE INDEX "case_scout_session_case_id_idx" ON "case_scout_session"("case_id");

-- AddForeignKey
ALTER TABLE "case_scout_session" ADD CONSTRAINT "case_scout_session_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "case_scout_night"("run_id") ON DELETE CASCADE ON UPDATE CASCADE;
