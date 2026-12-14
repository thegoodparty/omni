-- When the stall sweep last posted about a send (ENG-11894).
ALTER TABLE "outreach_email" ADD COLUMN "stall_alerted_at" TIMESTAMP(3);
