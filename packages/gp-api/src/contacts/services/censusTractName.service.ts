import { Injectable } from '@nestjs/common'
import { CensusTractNameSource } from '../../generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { StatsService } from '@/peopleDb/services/stats.service'
import type { PeopleDataset } from '@/peopleDb/services/peopleDataset.service'
import type { TractPlace } from '@/peopleDb/databricks/districtCensusSql.util'
import { GeoapifyReverseGeocodeService } from '@/vendors/geoapify/services/geoapifyReverseGeocode.service'
import {
  tractLabelParts,
  tractLabels,
  streetName,
  type TractLabelParts,
} from '../utils/censusTractName.util'

// Reverse geocodes at a time, under Geoapify's per-second rate limit.
const GEOCODE_CONCURRENCY = 4

// A census tract's human name for the civic panel's seats. Each tract is
// named once, ever, and the name kept in census_tract_name: reads only look
// it up, and only fillMissing, run on a managed panel approval and after a
// civic panel summary read's response, calls Geoapify.
@Injectable()
export class CensusTractNameService extends createPrismaBase(
  MODELS.CensusTractName,
) {
  // Tracts being named in this process, so two reads at once do not pay
  // for the same tract twice.
  private readonly naming = new Set<string>()

  constructor(
    private readonly stats: StatsService,
    private readonly geocoder: GeoapifyReverseGeocodeService,
  ) {
    super()
  }

  // Each named tract's label among the given ones (a district's tracts),
  // told apart where two share a name. A tract with no name yet, or one
  // that cannot yet be told apart in words, is left out, so the page calls
  // it a part of the place.
  async labelsFor(tracts: string[]): Promise<Map<string, string>> {
    if (tracts.length === 0) return new Map()
    return tractLabels(await this.rowsOf(tracts))
  }

  // The same labels in parts, so a list can write each one short.
  async labelPartsFor(tracts: string[]): Promise<Map<string, TractLabelParts>> {
    if (tracts.length === 0) return new Map()
    return tractLabelParts(await this.rowsOf(tracts))
  }

  private rowsOf(tracts: string[]) {
    return this.model.findMany({
      where: { tractGeoid: { in: tracts } },
      select: {
        tractGeoid: true,
        name: true,
        source: true,
        street: true,
        lat: true,
        lng: true,
      },
    })
  }

  // Names the given tracts that have no row yet, and places the named ones
  // whose label is still alike another's but have no point, stored before
  // points were. Never throws: a failure leaves the tract as it was, to be
  // tried on a later read.
  async fillMissing(
    district: { districtId: string; dataset: PeopleDataset },
    tracts: string[],
  ): Promise<void> {
    try {
      const known = await this.rowsOf(tracts)
      const labels = tractLabels(known)
      const named = new Set(known.map((row) => row.tractGeoid))
      const missing = tracts.filter(
        (tract) => !named.has(tract) && !this.naming.has(tract),
      )
      const unplaced = known
        .filter(
          (row) =>
            row.name !== null &&
            row.lat === null &&
            !labels.has(row.tractGeoid) &&
            !this.naming.has(row.tractGeoid),
        )
        .map((row) => row.tractGeoid)
      const work = [...missing, ...unplaced]
      if (work.length === 0) return
      for (const tract of work) this.naming.add(tract)
      try {
        const places = await this.stats.findTractPlaces(
          district.districtId,
          district.dataset,
          work,
        )
        const byTract = new Map(places.map((place) => [place.tract, place]))
        for (const tract of unplaced) {
          const point = byTract.get(tract)?.point
          if (point) {
            await this.model.update({
              where: { tractGeoid: tract },
              data: { lat: point.lat, lng: point.lng },
            })
          }
        }
        const queue = [...missing]
        const worker = async () => {
          for (let tract = queue.shift(); tract; tract = queue.shift()) {
            await this.name(tract, byTract.get(tract) ?? null)
          }
        }
        await Promise.all(
          Array.from({ length: GEOCODE_CONCURRENCY }, () => worker()),
        )
      } finally {
        for (const tract of work) this.naming.delete(tract)
      }
    } catch (error) {
      this.logger.warn(
        { message: error instanceof Error ? error.message : String(error) },
        'Census tract naming failed',
      )
    }
  }

  // The street name is written first, claiming the tract, so a second
  // process sees the row and never geocodes it too. A neighborhood then
  // replaces it; a failed geocode removes the claim so a later read tries
  // again.
  private async name(tract: string, place: TractPlace | null): Promise<void> {
    const street = place ? streetName(place) : null
    try {
      await this.model.create({
        data: {
          tractGeoid: tract,
          name: street ? `around ${street}` : null,
          source: street
            ? CensusTractNameSource.street
            : CensusTractNameSource.none,
          street,
          lat: place?.point?.lat ?? null,
          lng: place?.point?.lng ?? null,
        },
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) return
      throw error
    }
    if (!place?.point) return
    const found = await this.geocoder.neighborhoodAt(place.point)
    if (found.status === 'failed') {
      await this.model.delete({ where: { tractGeoid: tract } })
      return
    }
    if (found.name) {
      await this.model.update({
        where: { tractGeoid: tract },
        data: { name: found.name, source: CensusTractNameSource.neighborhood },
      })
    }
  }
}
