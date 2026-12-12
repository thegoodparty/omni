ALTER TABLE "priority" ADD COLUMN "focus_citation_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "community_issue" ADD COLUMN "focus_citation_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "priority_focus_option" ADD COLUMN "focus_citation_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
