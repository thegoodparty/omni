import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { ElectionDistrictService } from '../services/electionDistrict.service'
import {
  PeopleAggregatesResponse,
  PeopleAggregatesResponseSchema,
  PeopleListDetailAggregatesResponse,
  PeopleListDetailAggregatesResponseSchema,
  PeopleOverlapCountResponse,
  PeopleOverlapCountResponseSchema,
  PeoplePrecinctsResponseSchema,
  type IdOverrides,
  type PeoplePrecinctsResponse,
} from '@goodparty_org/contracts'
import {
  AggregatesDTO,
  ListPeopleDTO,
  FilterSetCountsDTO,
  OverlapCountDTO,
  SamplePeopleDTO,
} from '../schemas/people.schema'
import { filtersSchema } from '../schemas/filters.schema'
import {
  VOTER_DATA_UNAVAILABLE_ERROR_CODE,
  VOTER_DATA_UNREACHABLE_ERROR_CODE,
  VOTER_QUERY_TIMEOUT_ERROR_CODE,
} from '@/shared/constants/voterData.consts'
import { hash32 } from '../util/hash.util'
import { buildVoterSelectSql, type BaseDbPerson } from '../voter.select'
import { transformToPersonOutput } from '../utils/transformToPersonOutput.util'
import type { DbxStatement } from './databricksVoterSql.util'
import {
  buildAggregatesSql,
  buildListDetailAggregatesSql,
  buildCountSql,
  buildFilterSetCountsSql,
  buildOverlapCountSql,
  buildPrecinctsSql,
  buildPrecinctLandlinesSql,
  buildPrecinctMembersSql,
  MAX_PRECINCT_OPTIONS,
  buildPageSql,
  buildPersonSql,
  buildSampleSql,
  HOUSEHOLD_PAGE_COLUMNS,
  buildDoorKnockingEvaluateSql,
  buildDoorKnockingResidentsSql,
  buildWalkableAreaSql,
  DOOR_KNOCKING_RESIDENT_COLUMNS,
  type DbxDistrict,
  type DbxEvaluateRow,
  type DbxResidentRow,
  type DbxWalkableHouseholdRow,
  type DbxScopeArgs,
  contactOverlayTable,
} from './databricksVoterSql.util'
import type { PeopleDataset } from '../services/peopleDataset.service'
import type { FilterData } from '../schemas/filters.schema'
import {
  buildRankPrecinctsSql,
  buildRecommendedListCountsSql,
  buildRecommendedListCountsSqlBatches,
  type RecommendedListCountOutcome,
  type RecommendedListCountScope,
} from './databricksRecommendedListsSql.util'
import {
  DoorKnockingEvaluateDTO,
  DoorKnockingResidentsDTO,
  WalkableAreaDTO,
} from '../schemas/doorKnocking.schema'
import {
  buildDistrictStatsSql,
  districtStatsCountFlags,
  mapDistrictStatsRows,
  type ComputedDistrictStats,
} from './databricksDistrictStatsSql.util'
import { type AffinityColumn } from '../affinityColumns.const'
import {
  buildAnswerCellsSql,
  buildThemeCellsSql,
  buildDistrictCellsSql,
  buildDistrictCensusSql,
  buildDistrictCompositionSql,
  buildDistrictTractAdultsSql,
  buildPlaceBubblesSql,
  buildPoolCellsSql,
  buildReachHomesSql,
  buildReachPeopleSql,
  buildRespondentCellsSql,
  buildTractGridCellsSql,
  buildTractPlacesSql,
  mapAcsCounts,
  mapAnswerCells,
  mapThemeCells,
  mapDistrictCells,
  mapGridCells,
  mapPlaceBubbles,
  mapReachHomes,
  mapRespondentCells,
  mapTractAdults,
  mapTractPlaces,
  sampleWeightSql,
  type AnswerCell,
  type DistrictCell,
  type DistrictCells,
  type PlaceBubbleCell,
  type PersonAnswer,
  type ReachChannelCell,
  type ReachGroupCell,
  type ReachHomes,
  type ThemeCell,
  type TractPlace,
  type WeightingInputs,
} from './districtCensusSql.util'
import {
  buildContactUploadMatchSql,
  mapContactUploadMatchRows,
  type ContactUploadMatchCandidateRow,
  type ContactUploadMatchInputRow,
} from './contactUploadMatchSql.util'
import {
  PeopleDbxClientAbortedError,
  PeopleDbxStatementClient,
  PeopleDbxStatementTooLargeError,
  PeopleDbxTimeoutError,
  PeopleDbxUnavailableError,
  requestAbortSignal,
} from './peopleDbxStatement.client'

const STATE_DISTRICT_TYPE = 'State'

const DEFAULT_SAMPLE_SIZE = 500

// Cut to roughly three times the requested size so the LIMIT has slack to fill
// even when the hash slice lands unevenly, and cap the divisor so a huge
// population cannot slice itself down to fewer rows than were asked for.
const SAMPLE_OVERSAMPLE_FACTOR = 3
const MAX_SAMPLE_HASH_DIVISOR = 10000

const EMPTY_FILTERS = filtersSchema.parse({})

// Rotates every minute so successive calls return different people, which is
// what the sample is for; stable within a minute so a retry is idempotent.
// `| 0` because hash32 returns unsigned 32-bit and the parameter binds as INT:
// a district whose hash lands above 2^31-1 is otherwise rejected outright.
//
// A caller that names the draw (`seedKey`) gets the same people whenever it
// asks, so a list's sample can be drawn again the same way.
const sampleSeed = (districtId: string, seedKey?: string): number =>
  hash32(`${districtId}:${seedKey ?? Math.floor(Date.now() / 60_000)}`) | 0

const TIMEOUT_MESSAGE =
  'The voter query took too long to run. Narrow the audience and try again.'

const UNAVAILABLE_MESSAGE =
  'Voter data is temporarily unavailable. This is a connection problem, not ' +
  'an empty district — try again shortly.'

const TOO_LARGE_MESSAGE =
  'This selection carries too many individually listed people to query. ' +
  'Narrow it and try again.'

// Only these two columns of the list projection are integers; everything else
// in the L2 uniform is text, and JSON_ARRAY hands every value back as a string
// regardless.
const NUMERIC_LIST_COLUMNS = new Set<string>([
  'Age_Int',
  'Estimated_Income_Amount_Int',
])

// L2 district-type columns are word characters only -- all 181 in use match.
const SAFE_IDENTIFIER = /^[A-Za-z0-9_]+$/

const NUMERIC_RESIDENT_COLUMNS = new Set<string>([
  'Age_Int',
  'Estimated_Income_Amount_Int',
])

export type RankedPrecinct = {
  county: string
  precinct: string
  voters: number
}

export type RankPrecinctsResult = {
  precincts: RankedPrecinct[]
  totalVoters: number
}

export type PrecinctLandlines = {
  county: string
  precinct: string
  landlines: number
}

export type PrecinctLandlinesResult = {
  precincts: PrecinctLandlines[]
  truncated: boolean
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

const toRecord = (
  columns: readonly string[],
  row: Array<string | null>,
): Record<string, string | null> => {
  const record: Record<string, string | null> = {}
  columns.forEach((column, index) => {
    record[column] = row[index] ?? null
  })
  return record
}

@Injectable()
export class DatabricksVoterService {
  // District rows are immutable reference data and one list-detail request
  // resolves the same district four times over, so caching saves three round
  // trips per request rather than shaving a query.
  //
  // Holds only the district's identity, never the table: the dataset is a
  // per-organization decision, and caching a resolved table here would hand
  // one org's people to another org scoped to the same district.
  private readonly districts = new Map<
    string,
    Omit<DbxDistrict, 'dataset' | 'table'>
  >()

  constructor(
    private readonly logger: PinoLogger,
    private readonly client: PeopleDbxStatementClient,
    private readonly districtService: ElectionDistrictService,
  ) {
    this.logger.setContext(DatabricksVoterService.name)
  }

  // Resolved from the election database, which owns the District table -- not
  // from Databricks (a measured p90 of 8.6s for one keyed row, at the head of
  // every voter read) and no longer from people-db either. Reading the owner
  // directly is what leaves a Databricks-served read touching people-db not at
  // all. Memoized per process, so a district costs one query per task.
  async resolveDistrict(
    districtId: string,
    dataset: PeopleDataset,
  ): Promise<DbxDistrict> {
    const withTable = (
      identity: Omit<DbxDistrict, 'dataset' | 'table'>,
    ): DbxDistrict => ({
      ...identity,
      dataset,
      table: contactOverlayTable({ ...identity, dataset }),
    })
    const cached = this.districts.get(districtId)
    if (cached) return withTable(cached)
    const { type, name, state } =
      await this.districtService.findDistrictById(districtId)
    const district = {
      districtId,
      state,
      districtType: type,
      districtName: name,
      // A State district whose name is the state has no membership rows at
      // all, which is why the Postgres path drops the district predicate.
      useVoterOnlyPath: type === STATE_DISTRICT_TYPE && name === state,
    }
    // `type` is spliced into the SQL as a column IDENTIFIER, which cannot be a
    // bound parameter, so it is checked before it gets there. It arrives from
    // the election database's District table rather than from a caller, so
    // this guards our own ingest rather than user input -- and a character
    // class is the whole of that guard: a value that fails it cannot form
    // valid SQL. This used to query information_schema on every process to
    // confirm the column existed too, which answered a different question at
    // the cost of an uncached metadata round trip on the first voter read of
    // every task.
    if (!district.useVoterOnlyPath && !SAFE_IDENTIFIER.test(type)) {
      throw new InternalServerErrorException(
        `District ${districtId} has type "${type}", which is not a usable ` +
          'column name on the voter table',
      )
    }
    this.districts.set(districtId, district)
    return withTable(district)
  }

  async getAggregates(
    dto: AggregatesDTO,
    dataset: PeopleDataset,
  ): Promise<PeopleAggregatesResponse> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { rows } = await this.run(
      buildAggregatesSql({
        district,
        filters: dto.filters,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        affinityColumn: dto.affinityColumn,
      }),
    )
    const [row] = rows
    return PeopleAggregatesResponseSchema.parse({
      count: Number(row?.[0] ?? 0),
      avgAge: row?.[1] == null ? null : Number(row[1]),
      avgIncome: row?.[2] == null ? null : Number(row[2]),
    })
  }

  async findPoolCells(
    dto: AggregatesDTO,
    dataset: PeopleDataset,
  ): Promise<DistrictCell[]> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { rows } = await this.run(
      buildPoolCellsSql({
        district,
        filters: dto.filters,
        search: dto.search,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        affinityColumn: dto.affinityColumn,
      }),
    )
    return mapDistrictCells(rows)
  }

  // The ids of the people in a group a text cannot reach (no cell phone on
  // file; for a call, with a landline), up to `limit`.
  async findReachPeople(
    districtId: string,
    dataset: PeopleDataset,
    args: {
      group: ReachGroupCell
      channel: ReachChannelCell
      excludeIds: readonly string[]
      limit: number
    },
  ): Promise<string[]> {
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.run(buildReachPeopleSql({ district, ...args }))
    return rows.flatMap((row) => (row[0] ? [row[0]] : []))
  }

  async findReachHomes(
    districtId: string,
    dataset: PeopleDataset,
    args: { group: ReachGroupCell; excludeIds: readonly string[] },
  ): Promise<ReachHomes> {
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.run(buildReachHomesSql({ district, ...args }))
    return mapReachHomes(rows)
  }

  async getListDetailAggregates(
    dto: AggregatesDTO,
    dataset: PeopleDataset,
    options: { countNewContacts?: boolean } = {},
  ): Promise<PeopleListDetailAggregatesResponse> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const countNew =
      options.countNewContacts === true && dataset.overlayUploads === true
    const { rows } = await this.run(
      buildListDetailAggregatesSql({
        district,
        filters: dto.filters,
        search: dto.search,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        affinityColumn: dto.affinityColumn,
        countNewContacts: countNew,
      }),
    )
    const [row] = rows
    return PeopleListDetailAggregatesResponseSchema.parse({
      count: Number(row?.[0] ?? 0),
      avgAge: row?.[1] == null ? null : Number(row[1]),
      avgIncome: row?.[2] == null ? null : Number(row[2]),
      sms: Number(row?.[3] ?? 0),
      robocall: Number(row?.[4] ?? 0),
      phoneBanking: Number(row?.[5] ?? 0),
      doorKnocking: Number(row?.[6] ?? 0),
      email: Number(row?.[7] ?? 0),
      ...(countNew
        ? {
            newContacts: {
              count: Number(row?.[8] ?? 0),
              sms: Number(row?.[9] ?? 0),
              robocall: Number(row?.[10] ?? 0),
              phoneBanking: Number(row?.[11] ?? 0),
              doorKnocking: Number(row?.[12] ?? 0),
              email: Number(row?.[13] ?? 0),
            },
          }
        : {}),
    })
  }

  // One count per set, in the sets' order, from one statement.
  async getFilterSetCounts(
    dto: FilterSetCountsDTO,
    dataset: PeopleDataset,
  ): Promise<number[]> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { rows } = await this.run(
      buildFilterSetCountsSql({
        district,
        filters: dto.filters,
        sets: dto.sets,
      }),
    )
    const [row] = rows
    return dto.sets.map((_, i) => Number(row?.[i] ?? 0))
  }

  async getOverlapCount(
    dto: OverlapCountDTO,
    dataset: PeopleDataset,
  ): Promise<PeopleOverlapCountResponse> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { rows } = await this.run(
      buildOverlapCountSql({
        district,
        filters: dto.filters,
        search: dto.search,
        savedFilterSets: dto.savedFilterSets,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        affinityColumn: dto.affinityColumn,
      }),
    )
    return PeopleOverlapCountResponseSchema.parse({
      count: Number(rows[0]?.[0] ?? 0),
    })
  }

  // Scoped to the district for the same reason the Postgres path is: an id
  // from another office must not resolve through this drawer. The two
  // not-found messages mirror Postgres exactly, because the webapp
  // distinguishes "not in this district" from "no such person".
  async findPerson(id: string, districtId: string, dataset: PeopleDataset) {
    const district = await this.resolveDistrict(districtId, dataset)
    const { columnNames } = buildVoterSelectSql()
    const { rows } = await this.run(
      buildPersonSql({
        district,
        filters: EMPTY_FILTERS,
        columns: columnNames,
        id,
      }),
    )
    const [row] = rows
    if (!row) {
      if (!district.useVoterOnlyPath) {
        throw new NotFoundException('Person not found in district')
      }
      throw new NotFoundException(`Person with ID ${id} not found`)
    }
    const person = transformToPersonOutput(toDbPerson(columnNames, row))
    // The trailing L2 early/absentee column buildPersonSql adds. Set only
    // when true, so a person L2 has not reported keeps its old shape.
    return row[columnNames.length] === 'true'
      ? { ...person, voted: true }
      : person
  }

  async findPrecincts(
    districtId: string,
    dataset: PeopleDataset,
  ): Promise<PeoplePrecinctsResponse> {
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.run(buildPrecinctsSql({ district }))
    // The statement asks for one row past the cap purely so this comparison
    // can tell a full list from a clipped one; that extra row is dropped.
    const truncated = rows.length > MAX_PRECINCT_OPTIONS
    const options = (
      truncated ? rows.slice(0, MAX_PRECINCT_OPTIONS) : rows
    ).map((row) => ({
      county: row[0] ?? '',
      // A SQL NULL precinct is the Unknown bucket. Normalised to '' here so
      // the wire shape stays a plain string and encode/decode round-trips
      // it, rather than making every consumer handle a nullable.
      precinct: row[1] ?? '',
      voters: Number(row[2] ?? 0),
    }))
    return PeoplePrecinctsResponseSchema.parse({ options, truncated })
  }

  // Landline voters per (County, Precinct). The Unknown bucket comes back as
  // precinct '' exactly as in findPrecincts; the caller decides to drop it.
  async findPrecinctLandlines(
    district: DbxDistrict,
  ): Promise<PrecinctLandlinesResult> {
    const { rows } = await this.run(buildPrecinctLandlinesSql({ district }))
    const truncated = rows.length > MAX_PRECINCT_OPTIONS
    const precincts = (
      truncated ? rows.slice(0, MAX_PRECINCT_OPTIONS) : rows
    ).map((row) => ({
      county: row[0] ?? '',
      precinct: row[1] ?? '',
      landlines: Number(row[2] ?? 0),
    }))
    return { precincts, truncated }
  }

  // The given people counted per (County, Precinct). A NULL precinct is ''
  // as in findPrecincts.
  async findPrecinctMembers(
    districtId: string,
    dataset: PeopleDataset,
    personIds: string[],
  ): Promise<Array<{ county: string; precinct: string; people: number }>> {
    if (personIds.length === 0) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.run(
      buildPrecinctMembersSql({ district, personIds }),
    )
    return rows.map((row) => ({
      county: row[0] ?? '',
      precinct: row[1] ?? '',
      people: Number(row[2] ?? 0),
    }))
  }

  // Every variant's count from the statement scan, in the order given. The
  // recommended-lists endpoint used to ask for one statement per variant, so
  // a single page view put up to thirteen district-wide aggregates on the
  // warehouse at once; this is the same collapse buildListDetailAggregatesSql
  // applies to the reachability tiles. Only an org whose inlined id sets
  // exceed one statement's byte budget gets more than one, and each still
  // carries a whole batch of variants.
  //
  // Failure is per variant only where the failure can belong to one variant:
  // a slow predicate (timeout) or an oversized id set retries its variants
  // individually. Timeout retries run concurrently so the fallback costs at
  // most one more statement ceiling instead of N in series. A client abort,
  // an unreachable warehouse or any other shared failure rethrows instead of
  // fanning out more statements, and every retry stops once the request's
  // abort signal fires.
  async countsForFilters(
    district: DbxDistrict,
    variants: ReadonlyArray<RecommendedListCountScope>,
  ): Promise<RecommendedListCountOutcome[]> {
    if (variants.length === 0) return []
    const batches = buildRecommendedListCountsSqlBatches({
      district,
      variants,
    })
    const outcomes: RecommendedListCountOutcome[] = variants.map(() => ({
      error: new Error('Recommended list count was not read'),
    }))
    const readRow = async (statement: DbxStatement) => {
      const { rows } = await this.run(statement)
      return rows[0] ?? []
    }

    await Promise.all(
      batches.map(async ({ statement, variantIndices }) => {
        try {
          const row = await readRow(statement)
          variantIndices.forEach((variantIndex, columnIndex) => {
            outcomes[variantIndex] = {
              count: Number(row[columnIndex] ?? 0),
            }
          })
          return
        } catch (error) {
          if (
            error instanceof PeopleDbxClientAbortedError ||
            requestAbortSignal.getStore()?.aborted === true
          ) {
            throw error instanceof PeopleDbxClientAbortedError
              ? error
              : new PeopleDbxClientAbortedError()
          }
          // A warehouse that is down (or an auth failure) says nothing about
          // any one variant, and retrying each would add N more statements to
          // an already failing warehouse.
          if (
            error instanceof PeopleDbxUnavailableError ||
            error instanceof BadGatewayException
          ) {
            throw error
          }
          const tooLarge =
            error instanceof PeopleDbxStatementTooLargeError ||
            error instanceof BadRequestException
          const timedOut =
            error instanceof PeopleDbxTimeoutError ||
            error instanceof GatewayTimeoutException
          // Any other shared failure would repeat the same broken statement
          // once per variant, so fail the call as a whole.
          if (!tooLarge && !timedOut) throw error

          // A one-variant batch has nowhere to fall back to, and it is also
          // the shape a single oversized variant takes. Record its failure
          // alone and let the other batches stand.
          if (variantIndices.length === 1) {
            const variantIndex = variantIndices[0]
            if (variantIndex !== undefined) {
              outcomes[variantIndex] = { error: toError(error) }
            }
            return
          }

          const retryOne = async (variantIndex: number) => {
            const variant = variants[variantIndex]
            if (!variant) return
            if (requestAbortSignal.getStore()?.aborted === true) {
              throw new PeopleDbxClientAbortedError()
            }
            try {
              const row = await readRow(
                buildRecommendedListCountsSql({
                  district,
                  variants: [variant],
                }),
              )
              outcomes[variantIndex] = { count: Number(row[0] ?? 0) }
            } catch (retryError) {
              if (
                retryError instanceof PeopleDbxClientAbortedError ||
                requestAbortSignal.getStore()?.aborted === true
              ) {
                throw retryError instanceof PeopleDbxClientAbortedError
                  ? retryError
                  : new PeopleDbxClientAbortedError()
              }
              if (
                retryError instanceof PeopleDbxUnavailableError ||
                retryError instanceof BadGatewayException
              ) {
                throw retryError
              }
              outcomes[variantIndex] = { error: toError(retryError) }
            }
          }

          if (timedOut) {
            await Promise.all(variantIndices.map((i) => retryOne(i)))
            return
          }
          for (const variantIndex of variantIndices) {
            await retryOne(variantIndex)
          }
          return
        }
      }),
    )

    return outcomes
  }

  // The door-knocking precinct picker: the variant's matching voters in the
  // top DOOR_PRECINCT_COUNT precincts by count. The SQL does the ranking and
  // the cut, so this only sums -- `totalVoters` is handed back rather than
  // left for the caller to re-derive because it IS the door list's count.
  async rankPrecincts(
    district: DbxDistrict,
    filters: FilterData,
    idOverrides?: IdOverrides,
    affinityColumn?: AffinityColumn,
  ): Promise<RankPrecinctsResult> {
    const { rows } = await this.run(
      buildRankPrecinctsSql({ district, filters, idOverrides, affinityColumn }),
    )
    const precincts: RankedPrecinct[] = rows.map((row) => ({
      county: row[0] ?? '',
      precinct: row[1] ?? '',
      voters: Number(row[2] ?? 0),
    }))
    return {
      precincts,
      totalVoters: precincts.reduce((sum, { voters }) => sum + voters, 0),
    }
  }

  async findPeople(
    dto: ListPeopleDTO,
    dataset: PeopleDataset,
    options: { signal?: AbortSignal } = {},
  ) {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { columnNames } = buildVoterSelectSql()
    const scope = {
      district,
      filters: dto.filters,
      search: dto.search,
      idOverrides: dto.idOverrides,
      contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
      affinityColumn: dto.affinityColumn,
    }
    const page = Math.max(1, dto.page)

    // Count and page run in PARALLEL, the same shape the Postgres path uses:
    // it is what decides the request's latency. There is no precomputed-stats
    // shortcut for the unfiltered count here — DistrictStats runs 8-22 days
    // stale and the live count is cheap enough not to need it.
    const { groupByHousehold } = dto
    const countNewContacts =
      dto.countNewContacts === true &&
      !groupByHousehold &&
      dataset.overlayUploads === true
    const [countRows, pageRows] = await Promise.all([
      dto.skipCount
        ? Promise.resolve(null)
        : this.run(
            buildCountSql({
              ...scope,
              groupByHousehold,
              countNewContacts,
              distinctLandline: dto.distinctLandline,
              distinctGeoTargetableCellPhone:
                dto.distinctGeoTargetableCellPhone,
              excludeCellPhoneKeys: dto.excludeCellPhoneKeys,
            }),
            options,
          ),
      this.run(
        buildPageSql({
          ...scope,
          columns: columnNames,
          take: dto.resultsPerPage,
          skip: (page - 1) * dto.resultsPerPage,
          groupByHousehold,
          afterId: dto.afterId,
        }),
        options,
      ),
    ])
    // Grouped mode appends the two household columns after the projection, so
    // the names have to grow with the row or toDbPerson misaligns them.
    const rowColumns = groupByHousehold
      ? [...columnNames, ...HOUSEHOLD_PAGE_COLUMNS]
      : columnNames

    const totalResults = countRows ? Number(countRows.rows[0]?.[0] ?? 0) : 0
    const totalPages = Math.max(1, Math.ceil(totalResults / dto.resultsPerPage))
    return {
      ...(countNewContacts && countRows
        ? { newContactsCount: Number(countRows.rows[0]?.[1] ?? 0) }
        : {}),
      pagination: {
        totalResults,
        currentPage: page,
        pageSize: dto.resultsPerPage,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
      people: pageRows.rows
        .map((row) => toDbPerson(rowColumns, row))
        .map(transformToPersonOutput),
    }
  }

  // All five dimensions aggregated from the voter rows in one statement. Needs
  // the district resolved first, because the aggregate is scoped the way every
  // other voter read is scoped rather than keyed on a precomputed row. The
  // census lookup rides alongside it via Promise.all rather than a second
  // await: it hits a 109k-row table, so it costs nothing next to the voter
  // scan, and a missing census row (~25% of districts) must never affect the
  // null/unavailable result that scan alone decides.
  async findStats(
    districtId: string,
    dataset: PeopleDataset,
    options: {
      countNewContacts?: boolean
    } = {},
  ): Promise<ComputedDistrictStats | null> {
    const district = await this.resolveDistrict(districtId, dataset)
    const statsRead = this.run(buildDistrictStatsSql(district, options))
    const counts = districtStatsCountFlags(district, options)
    // Failure-isolated: this figure is decorative next to the voter scan, so
    // a Databricks blip on it must not fail the primary stats read every
    // contacts card and poll depends on. A rejection here folds into the
    // same null-population state a district with no census row produces —
    // the failure still surfaces in the warn log, it just never propagates.
    //
    // Deliberately NOT through `run()`: that wrapper logs at error and
    // translates into an HTTP exception, both of which are wrong for a
    // failure this path swallows. Routing through it would emit an
    // error-level line on a request that ultimately succeeds, which is
    // exactly the kind of alert noise that costs us in query volume. The
    // client is still the same one, so the statement id is still collected.
    const censusRead = this.client
      .query(buildDistrictCensusSql(district))
      .catch((err: unknown) => {
        this.logger.warn(
          { err, districtId },
          'district census lookup failed; census population omitted',
        )
        return null
      })
    const [{ rows }, censusResult] = await Promise.all([statsRead, censusRead])
    const rawPopulation = censusResult?.rows[0]?.[0]
    // The mart's block allocation conserves population mass exactly rather
    // than whole persons per block, so the value is fractional by design.
    const districtPopulation =
      rawPopulation == null ? null : Math.round(Number(rawPopulation))
    return mapDistrictStatsRows(districtId, rows, districtPopulation, counts)
  }

  // What weighting needs: respondents counted by age band, gender, tenure
  // and tract, and the district's adults per tract.
  async findWeightingInputs(
    districtId: string,
    dataset: PeopleDataset,
    personIds: string[],
  ): Promise<WeightingInputs> {
    const district = await this.resolveDistrict(districtId, dataset)
    const [districtResult, cellResult, tractResult] = await Promise.all([
      this.client.query(buildDistrictCompositionSql(district)),
      personIds.length > 0
        ? this.client.query(buildRespondentCellsSql(district, personIds))
        : Promise.resolve({ columns: [], rows: [] }),
      this.client.query(buildDistrictTractAdultsSql(district)),
    ])
    const districtRow = districtResult.rows[0]
    return {
      district: districtRow ? mapAcsCounts(districtRow) : null,
      cells: mapRespondentCells(cellResult.rows),
      tractAdults: mapTractAdults(tractResult.rows),
    }
  }

  // The district's census row, its adults per tract, and its people counted
  // by age band, gender, tract and race.
  async findDistrictCells(
    districtId: string,
    dataset: PeopleDataset,
  ): Promise<DistrictCells> {
    const district = await this.resolveDistrict(districtId, dataset)
    const [districtResult, cellResult, tractAdults] = await Promise.all([
      this.client.query(buildDistrictCompositionSql(district)),
      this.client.query(buildDistrictCellsSql(district)),
      this.client
        .query(buildDistrictTractAdultsSql(district))
        .then(({ rows }) => mapTractAdults(rows))
        .catch((err: unknown) => {
          this.logger.warn(
            { err, districtId },
            'tract adults read failed; frame keeps the voter file tracts',
          )
          return new Map<string, number>()
        }),
    ])
    const districtRow = districtResult.rows[0]
    return {
      district: districtRow ? mapAcsCounts(districtRow) : null,
      cells: mapDistrictCells(cellResult.rows),
      tractAdults,
    }
  }

  async findAnswerCells(
    districtId: string,
    dataset: PeopleDataset,
    answers: PersonAnswer[],
  ): Promise<AnswerCell[]> {
    if (answers.length === 0) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.client.query(
      buildAnswerCellsSql(district, answers),
    )
    return mapAnswerCells(rows)
  }

  async findThemeCells(
    districtId: string,
    dataset: PeopleDataset,
    themes: string[][],
  ): Promise<ThemeCell[]> {
    if (themes.every((people) => people.length === 0)) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.client.query(
      buildThemeCellsSql(district, themes),
    )
    return mapThemeCells(rows)
  }

  async findTractGridCells(
    districtId: string,
    dataset: PeopleDataset,
    tracts: string[],
    cellDegrees: number,
  ): Promise<Array<{ row: number; col: number }>> {
    if (tracts.length === 0) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const result = await this.client.query(
      buildTractGridCellsSql(district, tracts, cellDegrees),
    )
    return mapGridCells(result.rows)
  }

  async findPlaceBubbles(
    districtId: string,
    dataset: PeopleDataset,
    personIds: string[],
    cellDegrees: number,
  ): Promise<PlaceBubbleCell[]> {
    if (personIds.length === 0) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows } = await this.client.query(
      buildPlaceBubblesSql(district, personIds, cellDegrees),
    )
    return mapPlaceBubbles(rows)
  }

  async findTractPlaces(
    districtId: string,
    dataset: PeopleDataset,
    tracts: string[],
  ): Promise<TractPlace[]> {
    if (tracts.length === 0) return []
    const district = await this.resolveDistrict(districtId, dataset)
    const result = await this.client.query(
      buildTractPlacesSql(district, tracts),
    )
    return mapTractPlaces(result.rows)
  }

  // Sizing comes from the district's own totals: the pre-cut divisor needs to
  // know how big the population is, and the two rejections below are product
  // behavior the Postgres path enforced (a missing-stats district unmounts the
  // surface rather than showing zero).
  //
  // Drawn within an audience (`filters`), the pool is that audience's own
  // count instead, and the cell-phone cut is left to the filters: an audience
  // already says how it is reached (has cell for a text, any phone for a
  // call), and the count has to read the same rows the draw does.
  async samplePeople(dto: SamplePeopleDTO, dataset: PeopleDataset) {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const size = dto.size ?? DEFAULT_SAMPLE_SIZE
    const hasCellPhone = dto.filters ? undefined : (dto.hasCellPhone ?? true)
    const excludeIds = dto.excludeIds ?? []
    const weights = dto.weights
    const scope: DbxScopeArgs = {
      district,
      filters: dto.filters ?? EMPTY_FILTERS,
      idOverrides: dto.idOverrides,
      contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
      affinityColumn: dto.affinityColumn,
      search: dto.search,
    }

    const pool = dto.filters
      ? Number((await this.run(buildCountSql(scope))).rows[0]?.[0] ?? 0)
      : await this.districtSamplePool(
          dto.districtId,
          dataset,
          hasCellPhone !== false,
        )
    const remaining = pool - Math.min(excludeIds.length, pool)
    if (remaining < size) {
      throw new BadRequestException(
        `Not enough non-excluded constituents ${remaining} to satisfy target: ${size}`,
      )
    }

    const desiredRows = size * SAMPLE_OVERSAMPLE_FACTOR
    let hashDivisor = Math.min(
      MAX_SAMPLE_HASH_DIVISOR,
      Math.max(1, Math.floor(remaining / desiredRows)),
    )

    const { columnNames } = buildVoterSelectSql()
    const seed = sampleSeed(dto.districtId, dto.seedKey)
    const draw = (divisor: number) =>
      this.run(
        buildSampleSql({
          ...scope,
          columns: columnNames,
          size,
          seed,
          hashDivisor: divisor,
          hasCellPhone,
          excludeIds,
          weight: weights && ((bag) => sampleWeightSql(bag, weights)),
        }),
      )
    let { rows } = await draw(hashDivisor)
    // The slice holds three times the request on average, so it can still
    // land short: a small draw by chance, or a stale pool count. Widen once
    // to a slice twice the size, then to the whole pool, which either fills
    // or proves the pool too small. Each step is fixed by the seed, so a seed
    // still maps to one set of people.
    for (const wider of [Math.floor(hashDivisor / 2), 1]) {
      if (rows.length >= size || hashDivisor <= 1) break
      hashDivisor = Math.max(1, wider)
      rows = (await draw(hashDivisor)).rows
    }
    if (rows.length < size) {
      throw new BadRequestException(
        `Not enough non-excluded constituents ${rows.length} to satisfy target: ${size}`,
      )
    }
    return rows
      .map((row) => toDbPerson(columnNames, row))
      .map(transformToPersonOutput)
  }

  private async districtSamplePool(
    districtId: string,
    dataset: PeopleDataset,
    cellOnly: boolean,
  ): Promise<number> {
    const stats = await this.findStats(districtId, dataset)
    if (!stats) {
      throw new BadRequestException({
        message: `District stats not available for districtId=${districtId}`,
        errorCode: VOTER_DATA_UNAVAILABLE_ERROR_CODE,
      })
    }
    return cellOnly
      ? stats.totalConstituentsWithCellPhone
      : stats.totalConstituents
  }

  // Both door-knocking reads return ROWS, not a finished response. The cap
  // check and the roster shaping stay in VoterDoorKnockingService so the
  // reject-rather-than-truncate guard and the display mapping have one
  // implementation across both engines rather than two that can drift.
  async doorKnockingEvaluateRows(
    dto: DoorKnockingEvaluateDTO,
    dataset: PeopleDataset,
    opts?: { requireRooftopAccuracy?: boolean },
  ): Promise<DbxEvaluateRow[]> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { columns, rows } = await this.run(
      buildDoorKnockingEvaluateSql({
        district,
        filters: dto.filters,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        affinityColumn: dto.affinityColumn,
        bbox: dto.bbox,
        maxPeople: dto.maxPeople,
        excludePersonIds: dto.excludePersonIds,
        requireRooftopAccuracy: opts?.requireRooftopAccuracy,
        tract: dto.tract,
      }),
    )
    return rows.map((row) => {
      const record = toRecord(columns, row)
      return {
        id: String(record.id),
        firstName: record.firstName ?? null,
        lastName: record.lastName ?? null,
        lat: Number(record.lat),
        lng: Number(record.lng),
        addressKey: String(record.addressKey),
        displayAddress: record.displayAddress ?? '',
      }
    })
  }

  async walkableAreaRows(
    dto: WalkableAreaDTO,
    dataset: PeopleDataset,
  ): Promise<DbxWalkableHouseholdRow[]> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { columns, rows } = await this.run(
      buildWalkableAreaSql({
        district,
        filters: dto.filters,
        idOverrides: dto.idOverrides,
        contactsMadeIdOverrides: dto.contactsMadeIdOverrides,
        households: dto.households,
        excludePersonIds: dto.excludePersonIds,
        tract: dto.tract,
      }),
    )
    return rows.map((row) => {
      const record = toRecord(columns, row)
      return {
        lat: Number(record.lat),
        lng: Number(record.lng),
        personIds: (record.personIds ?? '').split(',').filter(Boolean),
      }
    })
  }

  async doorKnockingResidentRows(
    dto: DoorKnockingResidentsDTO,
    dataset: PeopleDataset,
    residentsCap: number,
  ): Promise<DbxResidentRow[]> {
    const district = await this.resolveDistrict(dto.districtId, dataset)
    const { columns, rows } = await this.run(
      buildDoorKnockingResidentsSql({
        district,
        addressKeys: dto.addressKeys,
        residentsCap,
      }),
    )
    return rows.map((row) => {
      const record = toRecord(columns, row)
      const resident: Record<string, string | number | boolean | null> = {
        id: String(record.id),
        firstName: record.firstName ?? null,
        lastName: record.lastName ?? null,
        cellPhone: record.cellPhone ?? null,
        landline: record.landline ?? null,
        addressKey: String(record.addressKey),
        // JSON_ARRAY renders a boolean as the text 'true'/'false'.
        registered: record.registered === 'true',
      }
      for (const column of DOOR_KNOCKING_RESIDENT_COLUMNS) {
        const value = record[column] ?? null
        resident[column] =
          value !== null && NUMERIC_RESIDENT_COLUMNS.has(column)
            ? Number(value)
            : value
      }
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      return resident as DbxResidentRow
    })
  }

  async matchContactUploadRows(
    districtId: string,
    dataset: PeopleDataset,
    rows: ContactUploadMatchInputRow[],
    options: {
      signal?: AbortSignal
      // Exact house number and whole street name instead of the import path's
      // first-token prefix. See buildContactUploadMatchSql.
      strictAddress?: boolean
    } = {},
  ): Promise<ContactUploadMatchCandidateRow[]> {
    const district = await this.resolveDistrict(districtId, dataset)
    const { rows: result } = await this.run(
      buildContactUploadMatchSql({
        district,
        rows,
        strictAddress: options.strictAddress,
      }),
      options,
    )
    return mapContactUploadMatchRows(result)
  }

  private async run(
    statement: DbxStatement,
    options: { signal?: AbortSignal } = {},
  ) {
    try {
      return await this.client.query(statement, options)
    } catch (err) {
      if (err instanceof PeopleDbxStatementTooLargeError) {
        this.logger.error({ err }, 'databricks voter query is too large')
        throw new BadRequestException(TOO_LARGE_MESSAGE)
      }
      // 502, never a bare 500 and never an empty result: voter data has no
      // fallback store now, so an unreachable warehouse has to be diagnosable
      // and must not be mistaken for a district that simply has no voters.
      //
      // The error code carries that same intent one layer further out. Saying
      // "not an empty district" in a message a client then drops on the floor
      // for being a 5xx achieves nothing; the code is what lets the client
      // tell this 502 from a vendor's.
      if (err instanceof PeopleDbxUnavailableError) {
        this.logger.error({ err }, 'databricks voter data is unreachable')
        throw new BadGatewayException({
          message: UNAVAILABLE_MESSAGE,
          errorCode: VOTER_DATA_UNREACHABLE_ERROR_CODE,
        })
      }
      if (!(err instanceof PeopleDbxTimeoutError)) throw err
      this.logger.error({ err }, 'databricks voter query exceeded its ceiling')
      throw new GatewayTimeoutException({
        message: TIMEOUT_MESSAGE,
        errorCode: VOTER_QUERY_TIMEOUT_ERROR_CODE,
      })
    }
  }
}

const toDbPerson = (
  columns: readonly string[],
  row: Array<string | null>,
): BaseDbPerson => {
  const record: Record<string, string | number | boolean | null> = {}
  columns.forEach((column, index) => {
    const value = row[index] ?? null
    record[column] =
      column === 'ContactIsNew'
        ? value === 'true'
        : column === 'Registered_Voter' && value !== null
          ? value === 'true'
          : value !== null && NUMERIC_LIST_COLUMNS.has(column)
            ? Number(value)
            : value
  })
  // The projection is built from the same column list the Postgres select
  // uses, so the row is assembled dynamically and asserted once here rather
  // than restated field by field.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return record as BaseDbPerson
}
