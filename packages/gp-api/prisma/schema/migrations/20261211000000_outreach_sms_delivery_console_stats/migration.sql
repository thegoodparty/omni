-- The admin console's detail stats now come from this row instead of a live
-- Peerly detailedstats call on every page open (11-18s at prod p90). The
-- sweep already writes it; it just did not carry enough to render the page.
ALTER TABLE "outreach_sms_delivery"
  ADD COLUMN "sent_total" INTEGER,
  ADD COLUMN "received_total" INTEGER,
  ADD COLUMN "total_cost" DOUBLE PRECISION;

-- Existing rows only hold the three receipt counters. Reconstruct the sent
-- total from them and leave received/cost unknown (0) until each send's next
-- sweep read; the console renders the row either way and a send past its
-- window never reads again, so a wrong total there would be worse than 0.
UPDATE "outreach_sms_delivery"
SET
  "sent_total" = "delivered" + "failed" + "unconfirmed",
  "received_total" = 0,
  "total_cost" = 0;

ALTER TABLE "outreach_sms_delivery"
  ALTER COLUMN "sent_total" SET NOT NULL,
  ALTER COLUMN "received_total" SET NOT NULL,
  ALTER COLUMN "total_cost" SET NOT NULL;
