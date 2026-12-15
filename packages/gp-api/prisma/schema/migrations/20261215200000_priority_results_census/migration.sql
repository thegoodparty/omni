-- The warehouse counts behind a priority's results page, stored by a
-- background job so the page never waits on the warehouse.
CREATE TABLE "priority_results_census" (
    "priority_id" TEXT NOT NULL,
    "inputs_key" TEXT NOT NULL,
    "theme_cells" JSONB,
    "area_tracts" JSONB,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "priority_results_census_pkey" PRIMARY KEY ("priority_id")
);

-- AddForeignKey
ALTER TABLE "priority_results_census" ADD CONSTRAINT "priority_results_census_priority_id_fkey" FOREIGN KEY ("priority_id") REFERENCES "priority"("id") ON DELETE CASCADE ON UPDATE CASCADE;
