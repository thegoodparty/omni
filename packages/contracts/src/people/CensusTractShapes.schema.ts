import { z } from 'zod'
import { GeoJsonShapeSchema } from '../shared/GeoJsonShape.schema'

// A census tract's 11-digit GEOID: state, county, then the tract.
export const CENSUS_TRACT_GEOID_PATTERN = /^\d{11}$/

// The most tracts one map asks for. The places a map draws are the major
// tracts of a read, at most about 33, and a district read by areas sends
// every tract of its major areas.
export const MAX_CENSUS_TRACT_SHAPES = 400

// The outlines of the tracts a tract map draws, from census data, so the map
// shows parts of the district and never anyone's home.
export const CensusTractShapesQuerySchema = z.object({
  tracts: z
    .string()
    .transform((value) => [...new Set(value.split(',').filter(Boolean))])
    .pipe(
      z
        .array(z.string().regex(CENSUS_TRACT_GEOID_PATTERN))
        .min(1)
        .max(MAX_CENSUS_TRACT_SHAPES),
    ),
})
export type CensusTractShapesQuery = z.input<
  typeof CensusTractShapesQuerySchema
>

export const CensusTractShapeSchema = z.object({
  tract: z.string(),
  shape: GeoJsonShapeSchema,
})
export type CensusTractShape = z.infer<typeof CensusTractShapeSchema>

// A tract the Census Bureau has no outline for is left out.
export const CensusTractShapesResponseSchema = z.object({
  shapes: z.array(CensusTractShapeSchema),
})
export type CensusTractShapesResponse = z.infer<
  typeof CensusTractShapesResponseSchema
>
