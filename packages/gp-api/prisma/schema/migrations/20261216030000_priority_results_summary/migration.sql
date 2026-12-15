-- AlterTable
ALTER TABLE "feedback_synthesis_run" ADD COLUMN     "result_summary" TEXT,
ADD COLUMN     "top_answer_label" TEXT,
ADD COLUMN     "top_answer_phrase" TEXT;
