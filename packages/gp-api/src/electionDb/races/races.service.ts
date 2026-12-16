import { Injectable, NotFoundException } from '@nestjs/common'
import {
  buildColumnSelect,
  createElectionDbBase,
  ELECTION_MODELS,
} from '@/electionDb/electionDbBase.util'
import { RaceFilterDto } from './races.schema'
import { Prisma } from '@/generated/election-prisma'
import { findMergedRaceHeads } from './races.util'
import {
  extractFilingFee,
  FilingFeeResult,
} from '@/electionDb/positions/util/filingFee.util'

/**
 * Filing-fee result widened with the structured filing-office contact that
 * gp-api surfaces on the Pro-upgrade filing-instructions screen. The three
 * office fields come straight off the matched `Race` row (sourced from
 * BallotReady); the fee fields come from `extractFilingFee`. All nullable —
 * BallotReady leaves them blank for many races.
 */
export interface FilingDetailsByBrHashResult extends FilingFeeResult {
  filingOfficeAddress: string | null
  filingPhoneNumber: string | null
  paperworkInstructions: string | null
}

@Injectable()
export class RacesService extends createElectionDbBase(ELECTION_MODELS.Race) {
  async findRaces(filterDto: RaceFilterDto) {
    const {
      includePlace,
      includeCandidacies,
      state,
      placeSlug,
      positionLevel,
      raceSlug,
      electionDateStart,
      electionDateEnd,
      isPrimary,
      isRunoff,
      page,
      pageSize,
      raceColumns,
      placeColumns,
      candidacyColumns,
    } = filterDto

    // Resolve placeSlug to a scalar placeId up front rather than filtering on
    // the `Place` relation. The `where` below is reused by the slug `groupBy`
    // that bounds the page, and keeping every filter scalar avoids relying on
    // relation-filter support in `groupBy` (and lets both queries use the
    // placeId index directly).
    let placeIdFilter: string | undefined
    if (placeSlug) {
      const place = await this.client.place.findUnique({
        where: { slug: placeSlug },
        select: { id: true },
      })
      if (!place) {
        throw new NotFoundException(`No place found for slug: ${placeSlug}`)
      }
      placeIdFilter = place.id
    }

    const where: Prisma.RaceWhereInput = {
      ...(state ? { state } : {}),
      ...(placeIdFilter ? { placeId: placeIdFilter } : {}),
      ...(positionLevel ? { positionLevel } : {}),
      ...(raceSlug ? { slug: raceSlug } : {}),
      ...(isPrimary !== undefined ? { isPrimary } : {}),
      ...(isRunoff !== undefined ? { isRunoff } : {}),
      ...(electionDateStart || electionDateEnd
        ? {
            electionDate: {
              ...(electionDateStart
                ? { gte: new Date(electionDateStart) }
                : {}),
              ...(electionDateEnd ? { lte: new Date(electionDateEnd) } : {}),
            },
          }
        : {}),
    }

    const raceSelectBase: Prisma.RaceSelect | undefined = raceColumns
      ? (buildColumnSelect(raceColumns) as Prisma.RaceSelect)
      : undefined

    const placeInclude = this.buildPlaceInclude(placeColumns, includePlace)
    const candidacyInclude = this.buildCandidacyInclude(
      candidacyColumns,
      includeCandidacies,
    )

    const raceQueryObj = {
      ...(raceSelectBase ?? {}),
      ...(includePlace && { Place: placeInclude }),
      ...(includeCandidacies && { Candidacies: candidacyInclude }),
    }

    // Bound the result set. Pagination is over DISTINCT slugs rather than raw
    // rows: this endpoint collapses same-slug Race rows via
    // getDedupedRacesBySlug (merging positionNames), so a plain row-level
    // skip/take could split a slug group across a page boundary and hand
    // callers the same slug twice with a partial positionNames union. Instead
    // resolve the page's slugs first with a grouped query — GROUP BY slug with
    // LIMIT/OFFSET is pushed down to Postgres and reads only the indexed slug
    // column, so it stays memory-bounded — then fetch every row for exactly
    // those slugs so each returned slug is fully merged.
    const slugGroups = await this.model.groupBy({
      by: ['slug'],
      where,
      orderBy: { slug: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    })
    const pageSlugs = slugGroups.map((group) => group.slug)

    if (pageSlugs.length === 0) {
      // An empty page past the last result is a normal end-of-data signal for
      // an offset-paginated API, not a missing resource. Preserve the historic
      // 404 only for the first page genuinely matching nothing.
      if (page > 1) {
        return []
      }
      throw new NotFoundException(
        `No races found for query: ${JSON.stringify(where)}`,
      )
    }

    // `id` is the deterministic tiebreaker; slug order keeps same-slug rows
    // adjacent.
    const orderBy: Prisma.RaceOrderByWithRelationInput[] = [
      { slug: 'asc' },
      { id: 'asc' },
    ]

    // Without slug and positionNames in the selection there is nothing to
    // merge, and callers get every matching row as stored.
    if (
      raceSelectBase &&
      !(raceSelectBase.slug && raceSelectBase.positionNames)
    ) {
      return this.model.findMany({
        where: { ...where, slug: { in: pageSlugs } },
        select: raceQueryObj,
        orderBy,
      })
    }

    // Merge same-slug rows in Postgres. Loading every row for a slug, across
    // all election years and with full positionNames arrays, then merging in
    // JS froze the event loop on large counties (see getDedupedRacesBySlug,
    // which this replaces). The database returns one head row per slug with
    // positionNames already merged; the head's other columns and relations are
    // what the JS merge kept too (the first row by id).
    const heads = await findMergedRaceHeads(
      this.client,
      this.buildRawWhere(filterDto, placeIdFilter, pageSlugs),
      false,
    )
    const namesById = new Map(heads.map((h) => [h.id, h.positionNames]))
    const headIds = heads.map((h) => h.id)

    const races = raceSelectBase
      ? await this.model.findMany({
          where: { id: { in: headIds } },
          // `id` is how the merged names are matched back to their row; it is
          // dropped again below when the caller did not ask for it.
          select: { ...raceQueryObj, id: true, positionNames: false },
          orderBy,
        })
      : await this.model.findMany({
          where: { id: { in: headIds } },
          include: raceQueryObj,
          omit: { positionNames: true },
          orderBy,
        })

    return races.map(({ id, ...race }) => ({
      ...(raceSelectBase && !raceSelectBase.id ? {} : { id }),
      ...race,
      positionNames: namesById.get(id) ?? [],
    }))
  }

  // The `where` built in findRaces, as SQL for findMergedRaceHeads, with the
  // page's slugs added. Keep the two in step.
  private buildRawWhere(
    filterDto: RaceFilterDto,
    placeId: string | undefined,
    slugs: string[],
  ): Prisma.Sql {
    const { state, positionLevel, raceSlug, isPrimary, isRunoff } = filterDto
    const conditions = [Prisma.sql`slug = ANY(${slugs})`]
    if (state) conditions.push(Prisma.sql`state = ${state}`)
    if (placeId) conditions.push(Prisma.sql`place_id = ${placeId}::uuid`)
    if (positionLevel) {
      conditions.push(
        Prisma.sql`position_level = ${positionLevel}::"PositionLevel"`,
      )
    }
    if (raceSlug) conditions.push(Prisma.sql`slug = ${raceSlug}`)
    if (isPrimary !== undefined) {
      conditions.push(Prisma.sql`is_primary = ${isPrimary}`)
    }
    if (isRunoff !== undefined)
      conditions.push(Prisma.sql`is_runoff = ${isRunoff}`)
    if (filterDto.electionDateStart) {
      conditions.push(
        Prisma.sql`election_date >= ${new Date(filterDto.electionDateStart)}`,
      )
    }
    if (filterDto.electionDateEnd) {
      conditions.push(
        Prisma.sql`election_date <= ${new Date(filterDto.electionDateEnd)}`,
      )
    }
    return Prisma.join(conditions, ' AND ')
  }

  /**
   * Resolve a filing fee for a Race by its BallotReady hash (`br_hash_id`).
   * Used when the caller holds a specific race hash (the id gp-webapp persists
   * on an onboarded candidate) rather than a position id — a direct Race lookup
   * with no Position hop.
   *
   * `brHashId` isn't unique in the schema, so order by isPrimary/isRunoff
   * (general → primary → runoff) and take one for a deterministic pick.
   *
   * Returns all-nulls for both "no match" and "matched but BR has no fee" —
   * gp-api treats them identically.
   */
  async findFilingFeeByBrHashId(
    brHashId: string,
  ): Promise<FilingDetailsByBrHashResult> {
    const races = await this.model.findMany({
      where: { brHashId },
      select: {
        filingRequirements: true,
        salary: true,
        filingOfficeAddress: true,
        filingPhoneNumber: true,
        paperworkInstructions: true,
      },
      // Postgres sorts NULLs before `false` in ASC order, so an imported
      // row with isPrimary=NULL would beat a real general (false). Force
      // NULLs last to keep the general → primary → runoff preference
      // robust against missing flags in upstream data.
      orderBy: [
        { isPrimary: { sort: 'asc', nulls: 'last' } },
        { isRunoff: { sort: 'asc', nulls: 'last' } },
      ],
      take: 1,
    })
    const race = races[0]
    if (!race) {
      return {
        filingFee: null,
        filingRequirementsText: null,
        extractionSource: null,
        filingOfficeAddress: null,
        filingPhoneNumber: null,
        paperworkInstructions: null,
      }
    }
    return {
      ...extractFilingFee(race.filingRequirements, race.salary),
      filingOfficeAddress: race.filingOfficeAddress,
      filingPhoneNumber: race.filingPhoneNumber,
      paperworkInstructions: race.paperworkInstructions,
    }
  }

  /**
   * Resolve a position's election cadence (`Race.frequency`, an Int[] of
   * inter-election year gaps) and the matched race's election day, keyed by
   * the BallotReady race hash gp-api persists on `campaign.details.raceId`.
   * Mirrors `findFilingFeeByBrHashId`'s by-hash lookup — `brHashId` isn't
   * unique, so order general → primary → runoff for a deterministic pick.
   *
   * Returns empty frequency + null date for "no match" so the consumer can
   * treat a missing race and a race with no cadence identically.
   */
  async findFrequencyByBrHashId(
    brHashId: string,
  ): Promise<{ frequency: number[]; electionDate: string | null }> {
    const races = await this.model.findMany({
      where: { brHashId },
      select: {
        frequency: true,
        electionDate: true,
      },
      orderBy: [
        { isPrimary: { sort: 'asc', nulls: 'last' } },
        { isRunoff: { sort: 'asc', nulls: 'last' } },
      ],
      take: 1,
    })
    const race = races[0]
    if (!race) {
      return { frequency: [], electionDate: null }
    }
    return {
      frequency: race.frequency,
      electionDate: race.electionDate ? race.electionDate.toISOString() : null,
    }
  }

  /**
   * What the campaign race backfill needs to know about a race it is moving a
   * campaign from or to: whether BallotReady still returns it, its election
   * day, and its BallotReady position. Null when the snapshot has no row.
   */
  async findRaceStateByBrHashId(brHashId: string): Promise<{
    isMissingUpstream: boolean
    electionDate: string
    brPositionId: string | null
  } | null> {
    const race = await this.model.findFirst({
      where: { brHashId },
      select: {
        isMissingUpstream: true,
        electionDate: true,
        Position: { select: { brPositionId: true } },
      },
      orderBy: [
        { isPrimary: { sort: 'asc', nulls: 'last' } },
        { isRunoff: { sort: 'asc', nulls: 'last' } },
      ],
    })
    if (!race) return null
    return {
      isMissingUpstream: race.isMissingUpstream,
      electionDate: race.electionDate.toISOString().slice(0, 10),
      brPositionId: race.Position?.brPositionId ?? null,
    }
  }

  private buildPlaceInclude(
    placeColumns: string | undefined | null,
    includePlace: boolean | undefined | null,
  ) {
    if (!placeColumns) return true
    if (!includePlace) return true

    return {
      select: buildColumnSelect(placeColumns) as Prisma.PlaceSelect,
    }
  }

  private buildCandidacyInclude(
    candidacyColumns: string | undefined | null,
    includeCandidacies: boolean | undefined | null,
  ) {
    if (!includeCandidacies) return true

    // No explicit columns: include every candidacy scalar EXCEPT PII. Never
    // return bare `true` here — that expands to all columns and would leak
    // candidate emails through GET /races?includeCandidacies=true (CWE-306),
    // the same hole closed in candidacies.service.ts.
    if (!candidacyColumns) return { omit: { email: true } }

    return {
      select: buildColumnSelect(candidacyColumns) as Prisma.CandidacySelect,
    }
  }
}
