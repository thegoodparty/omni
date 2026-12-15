-- True for a future race BallotReady no longer returns (deleted, or re-created
-- under another election). Populated nightly by the gp-data-platform race mart;
-- read-only for the API. The office search excludes these races.
--
-- NOT NULL with a default: the mart publishes it non-null, and every existing
-- row is a race BallotReady still had when it was loaded.

-- AlterTable
ALTER TABLE "Race" ADD COLUMN     "is_missing_upstream" BOOLEAN NOT NULL DEFAULT false;
