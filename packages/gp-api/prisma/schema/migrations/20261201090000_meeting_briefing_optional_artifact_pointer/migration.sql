-- A briefing row no longer has to point at an S3 object. gp-api's own agents
-- keep the artifact in the JSONB column; only the PMF Engine and the seed
-- publish to S3. Every reader takes `artifact` first and falls back to the
-- object, so the pointer pair becoming nullable is what lets a native run
-- write its row without a second store.

-- AlterTable
ALTER TABLE "meeting_briefing" ALTER COLUMN "artifact_bucket" DROP NOT NULL;
ALTER TABLE "meeting_briefing" ALTER COLUMN "artifact_key" DROP NOT NULL;
