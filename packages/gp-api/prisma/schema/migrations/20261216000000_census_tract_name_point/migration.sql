-- Each named tract's residents' mean point, to tell apart tracts whose
-- names are still alike by direction instead of by tract number.
ALTER TABLE "census_tract_name" ADD COLUMN "lat" DOUBLE PRECISION,
ADD COLUMN "lng" DOUBLE PRECISION;
