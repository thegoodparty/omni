CREATE TABLE "deploy_backfill" (
  "name" TEXT NOT NULL,
  "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "deploy_backfill_pkey" PRIMARY KEY ("name")
);