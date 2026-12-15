-- The tract maps became bubble maps, so the tract outlines cached from
-- TIGERweb are no longer read.
DROP TABLE "census_tract_shape";

-- Where a priority's respondents live, stored with its other counts.
ALTER TABLE "priority_results_census" ADD COLUMN "bubbles" JSONB;

-- Where an office's civic panel members live, stored by a background job.
CREATE TABLE "civic_panel_bubbles" (
    "organization_slug" TEXT NOT NULL,
    "inputs_key" TEXT NOT NULL,
    "bubbles" JSONB,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "civic_panel_bubbles_pkey" PRIMARY KEY ("organization_slug")
);

-- AddForeignKey
ALTER TABLE "civic_panel_bubbles" ADD CONSTRAINT "civic_panel_bubbles_organization_slug_fkey" FOREIGN KEY ("organization_slug") REFERENCES "organization"("slug") ON DELETE CASCADE ON UPDATE CASCADE;
