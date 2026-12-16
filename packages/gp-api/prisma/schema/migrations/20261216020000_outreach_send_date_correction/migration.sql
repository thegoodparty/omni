-- AlterTable
ALTER TABLE "outreach" ADD COLUMN     "sent_on" TEXT,
ADD COLUMN     "send_date_corrected_at" TIMESTAMP(3),
ADD COLUMN     "send_date_corrected_by" TEXT,
ADD COLUMN     "send_date_corrected_from" TEXT;
