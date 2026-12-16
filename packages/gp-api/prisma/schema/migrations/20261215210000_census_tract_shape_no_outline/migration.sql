-- A tract TIGERweb has no outline for is kept with a null shape, so it is
-- not asked for again on every page load.
ALTER TABLE "census_tract_shape" ALTER COLUMN "shape" DROP NOT NULL;
