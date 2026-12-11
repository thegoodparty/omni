-- CreateEnum
CREATE TYPE "OutreachReviewVerdict" AS ENUM ('pass', 'unsure', 'fail');

-- CreateEnum
CREATE TYPE "OutreachReviewTrigger" AS ENUM ('finalize', 'candidate_edit', 'staff_edit');

-- CreateTable
CREATE TABLE "outreach_review" (
    "id" SERIAL NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outreach_id" INTEGER NOT NULL,
    "trigger" "OutreachReviewTrigger" NOT NULL,
    "verdict" "OutreachReviewVerdict" NOT NULL,
    "findings" JSONB NOT NULL,
    "message_hash" TEXT NOT NULL,
    "shadow" BOOLEAN NOT NULL,
    "auto_approved" BOOLEAN NOT NULL DEFAULT false,
    "model" TEXT,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "duration_ms" INTEGER NOT NULL,

    CONSTRAINT "outreach_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outreach_review_outreach_id_created_at_idx" ON "outreach_review"("outreach_id", "created_at");

-- AddForeignKey
ALTER TABLE "outreach_review" ADD CONSTRAINT "outreach_review_outreach_id_fkey" FOREIGN KEY ("outreach_id") REFERENCES "outreach"("id") ON DELETE CASCADE ON UPDATE CASCADE;
