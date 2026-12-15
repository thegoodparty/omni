import { BadGatewayException, Injectable } from '@nestjs/common'
import { z } from 'zod'
import {
  GeoJsonShapeSchema,
  type CensusTractShape,
} from '@goodparty_org/contracts'
import { Prisma } from '@/generated/prisma'
import { subDays } from 'date-fns'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'

// The Census Bureau's current census tracts. Public and keyless.
export const TIGERWEB_TRACTS_URL =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Tracts_Blocks/MapServer/0/query'

// GEOIDs per TIGERweb request: they ride in the query string.
const TRACTS_PER_REQUEST = 50
const TIGERWEB_TIMEOUT_MS = 15_000
// About 20 m at these latitudes: a tract map is drawn at city scale, and the
// full outlines are many times the size.
const SIMPLIFY_DEGREES = '0.0002'
// A tract TIGERweb has no outline for is asked again only after this long,
// so a map with one never costs a Census Bureau call per page load.
const NO_OUTLINE_RETRY_DAYS = 30

// A feature whose outline does not parse is left out, so one odd tract never
// costs the rest.
const TigerwebTractsSchema = z.object({
  features: z.array(
    z.object({
      properties: z.object({ GEOID: z.string() }),
      geometry: GeoJsonShapeSchema.nullable().catch(null),
    }),
  ),
})

// A census tract's outline for the tract maps. Each tract is fetched once,
// ever, and kept in census_tract_shape, so a map reads TIGERweb only for
// tracts no one has drawn before. A tract with no outline is kept as null.
@Injectable()
export class CensusTractShapeService extends createPrismaBase(
  MODELS.CensusTractShape,
) {
  async shapesFor(tracts: string[]): Promise<CensusTractShape[]> {
    const stored = await this.model.findMany({
      where: { tractGeoid: { in: tracts } },
      select: { tractGeoid: true, shape: true, createdAt: true },
    })
    const retryBefore = subDays(new Date(), NO_OUTLINE_RETRY_DAYS)
    const known = new Set(
      stored
        .filter((row) => row.shape !== null || row.createdAt > retryBefore)
        .map((row) => row.tractGeoid),
    )
    const missing = tracts.filter((tract) => !known.has(tract))
    const fetched = missing.length > 0 ? await this.fetchShapes(missing) : []
    if (missing.length > 0) {
      const outlined = new Set(fetched.map(({ tract }) => tract))
      await this.client.$transaction([
        this.model.deleteMany({
          where: {
            tractGeoid: { in: missing },
            shape: { equals: Prisma.DbNull },
          },
        }),
        this.model.createMany({
          data: [
            ...fetched.map(({ tract, shape }) => ({
              tractGeoid: tract,
              shape,
            })),
            ...missing
              .filter((tract) => !outlined.has(tract))
              .map((tract) => ({ tractGeoid: tract, shape: Prisma.DbNull })),
          ],
          skipDuplicates: true,
        }),
      ])
    }
    return [
      ...stored.flatMap((row) =>
        row.shape ? [{ tract: row.tractGeoid, shape: row.shape }] : [],
      ),
      ...fetched,
    ]
  }

  private async fetchShapes(tracts: string[]): Promise<CensusTractShape[]> {
    const batches: string[][] = []
    for (let start = 0; start < tracts.length; start += TRACTS_PER_REQUEST) {
      batches.push(tracts.slice(start, start + TRACTS_PER_REQUEST))
    }
    const results = await Promise.all(batches.map((batch) => this.fetch(batch)))
    return results.flat()
  }

  private async fetch(tracts: string[]): Promise<CensusTractShape[]> {
    const url = new URL(TIGERWEB_TRACTS_URL)
    url.search = new URLSearchParams({
      where: `GEOID IN (${tracts.map((tract) => `'${tract}'`).join(',')})`,
      outFields: 'GEOID',
      returnGeometry: 'true',
      outSR: '4326',
      geometryPrecision: '5',
      maxAllowableOffset: SIMPLIFY_DEGREES,
      f: 'geojson',
    }).toString()
    let body: z.infer<typeof TigerwebTractsSchema>
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(TIGERWEB_TIMEOUT_MS),
      })
      if (!response.ok) {
        throw new Error(`TIGERweb answered ${response.status}`)
      }
      body = TigerwebTractsSchema.parse(await response.json())
    } catch (err) {
      this.logger.error({ err, tracts: tracts.length }, 'TIGERweb read failed')
      throw new BadGatewayException('Census tract outlines are unavailable')
    }
    const wanted = new Set(tracts)
    return body.features.flatMap(({ properties, geometry }) =>
      geometry && wanted.has(properties.GEOID)
        ? [{ tract: properties.GEOID, shape: geometry }]
        : [],
    )
  }
}
