-- A census tract's outline, fetched once from TIGERweb.
CREATE TABLE "census_tract_shape" (
    "tract_geoid" TEXT NOT NULL,
    "shape" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "census_tract_shape_pkey" PRIMARY KEY ("tract_geoid")
);
