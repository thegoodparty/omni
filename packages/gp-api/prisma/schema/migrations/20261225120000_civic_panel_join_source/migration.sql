-- CreateEnum
CREATE TYPE "CivicPanelJoinSource" AS ENUM ('share');

-- AlterTable
ALTER TABLE "civic_panel_membership" ADD COLUMN "join_source" "CivicPanelJoinSource";
