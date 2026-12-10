-- The admin console's detail stats now come from this row instead of a live
-- Peerly detailedstats call on every page open (11-18s at prod p90). The
-- sweep already writes it; it just did not carry enough to render the page.

-- The job these receipts came from. A send whose Peerly job was replaced must
-- not show the old job's numbers, so the console compares this to the row's
-- live project_id before serving them. Null on existing rows: unknown, and
-- therefore never served as the current job's.
ALTER TABLE "outreach_sms_delivery" ADD COLUMN "project_id" TEXT;

-- Nullable, with a DB default. Nullable because existing rows cannot know
-- these values and a fabricated 0 would show staff "0 replies / $0.00" on a
-- send that really had both -- the console treats NULL as unknown and reads
-- live instead. The default is what makes this safe to deploy: migrations run
-- as a new task boots while the previous release's tasks keep serving until
-- the drain finishes, and that release's upsert omits all of these columns
-- (see prisma/CLAUDE.md Gotchas; this is the mechanism behind the 2026-11-12
-- dashboard-500s post-mortem, on the insert side). Without a default, every
-- insert from an old task would fail a not-null violation (23502).
ALTER TABLE "outreach_sms_delivery"
  ADD COLUMN "sent_total" INTEGER DEFAULT 0,
  ADD COLUMN "received_total" INTEGER DEFAULT 0,
  ADD COLUMN "total_cost" DOUBLE PRECISION DEFAULT 0;

-- Reconstruct the one total the old counters imply. received_total and
-- total_cost stay NULL: the old row never held replies or cost, and the
-- console must not read a made-up zero as a real figure.
UPDATE "outreach_sms_delivery"
SET "sent_total" = "delivered" + "failed" + "unconfirmed";
