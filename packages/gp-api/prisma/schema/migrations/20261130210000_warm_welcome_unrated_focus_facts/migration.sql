-- A card shown before a search had rated it is saved without facts. Nothing
-- stands in for a rating: the `default` source and the values saved with it
-- go.

-- AlterTable
ALTER TABLE "priority_focus_option" ALTER COLUMN "resident_interest" DROP NOT NULL,
ALTER COLUMN "resident_interest_source" DROP NOT NULL,
ALTER COLUMN "first_win" DROP NOT NULL,
ALTER COLUMN "first_win_source" DROP NOT NULL;

UPDATE "priority_focus_option"
SET "resident_interest" = NULL, "resident_interest_source" = NULL
WHERE "resident_interest_source" = 'default';

UPDATE "priority_focus_option"
SET "first_win" = NULL, "first_win_source" = NULL
WHERE "first_win_source" = 'default';

-- AlterEnum
BEGIN;
CREATE TYPE "FocusFactSource_new" AS ENUM ('local_sources', 'estimate');
ALTER TABLE "community_issue" ALTER COLUMN "first_win_source" TYPE "FocusFactSource_new" USING ("first_win_source"::text::"FocusFactSource_new");
ALTER TABLE "priority" ALTER COLUMN "resident_interest_source" TYPE "FocusFactSource_new" USING ("resident_interest_source"::text::"FocusFactSource_new");
ALTER TABLE "priority" ALTER COLUMN "first_win_source" TYPE "FocusFactSource_new" USING ("first_win_source"::text::"FocusFactSource_new");
ALTER TABLE "priority_focus_option" ALTER COLUMN "resident_interest_source" TYPE "FocusFactSource_new" USING ("resident_interest_source"::text::"FocusFactSource_new");
ALTER TABLE "priority_focus_option" ALTER COLUMN "first_win_source" TYPE "FocusFactSource_new" USING ("first_win_source"::text::"FocusFactSource_new");
ALTER TYPE "FocusFactSource" RENAME TO "FocusFactSource_old";
ALTER TYPE "FocusFactSource_new" RENAME TO "FocusFactSource";
DROP TYPE "public"."FocusFactSource_old";
COMMIT;
