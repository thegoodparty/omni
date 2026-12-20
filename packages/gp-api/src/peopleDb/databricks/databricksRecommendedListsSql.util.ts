import type { IdOverrides } from '@goodparty_org/contracts'
import type { AffinityColumn } from '../affinityColumns.const'
import type { FilterData } from '../schemas/filters.schema'
import {
  affinityColumnForDataset,
  buildScopeSql,
  buildVoterFiltersSql,
  col,
  createBag,
  type Bag,
  type DbxDistrict,
  type DbxScopeArgs,
  type DbxStatement,
} from './databricksVoterSql.util'

// How many precincts a door-knocking recommendation covers. Fixed, and
// fixed at three because our precincts are typically small enough that
// three of them is a reasonable walk list -- which is also what the source
// model has always said (Nigel's `anchorTurfs()` ranks by voter count
// descending and takes the top 3).
export const DOOR_PRECINCT_COUNT = 3

// One variant's matching voters, ranked by precinct for door-knocking
// targeting, cut to the top DOOR_PRECINCT_COUNT. Voters with no precinct on
// file are excluded rather than grouped: they otherwise collapse into a
// single synthetic county-level bucket (Precinct IS NULL) that has run as
// high as 17,140 voters in one sampled district and would rank like a real
// precinct, pointing a canvasser at no geography at all. Ranked by plain
// voter count, descending -- not density -- per the door-knocking precinct
// selection decision.
export const buildRankPrecinctsSql = (args: DbxScopeArgs): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, args)
  const county = col('County')
  const precinct = col('Precinct')
  const sql =
    `SELECT ${county} AS county, ${precinct} AS precinct,` +
    ` COUNT(*) AS voters` +
    ` FROM ${args.district.table} v ${scope}` +
    ` AND ${precinct} IS NOT NULL AND length(trim(${precinct})) > 0` +
    ` GROUP BY ${county}, ${precinct}` +
    ` ORDER BY voters DESC` +
    ` LIMIT ${bag.bind(DOOR_PRECINCT_COUNT, 'INT')}`
  return { sql, params: bag.params }
}

export type RecommendedListCountScope = {
  filters: FilterData
  idOverrides?: IdOverrides
  affinityColumn?: AffinityColumn
}

// One variant's count, or the failure that kept it from being sized. Kept per
// variant so one expensive or oversized card cannot take down the others.
export type RecommendedListCountOutcome = { count: number } | { error: Error }

// Nothing to AND onto the district scope below: each variant's own predicates
// are COUNT_IF arguments, not WHERE clauses.
const NO_FILTERS: FilterData = {
  filters: [],
  filterValues: {},
  filterOperators: {},
}

// The Statement Execution API rejects a statement over 16 MiB, and every
// variant inlines its own id sets (~40 bytes per id). Leave headroom below
// that ceiling so a large district's override sets cannot push several
// variants' columns over it and fail every counted card at once.
export const RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES = 12 * 1024 * 1024

const buildVariantColumn = (
  bag: Bag,
  district: DbxDistrict,
  variant: RecommendedListCountScope,
  index: number,
  hasOverlay: boolean,
): string => {
  const clause = buildVoterFiltersSql(
    bag,
    variant.filters,
    variant.idOverrides,
    undefined,
    affinityColumnForDataset({ district, ...variant }),
    hasOverlay,
  )
  return `COUNT_IF(${clause ?? 'TRUE'}) AS count_${index}`
}

// Every variant's count from ONE scan of the district. A request sizes as many
// as thirteen variants, and one statement per variant put that many concurrent
// aggregates on a four-cluster serverless warehouse per page view -- the same
// fan-out buildListDetailAggregatesSql was built to remove for the reachability
// tiles. Sharing the scan costs the variants their independence: a failed
// statement now fails every counted variant rather than one card, which is the
// price of not asking the warehouse the same question thirteen times.
//
// COUNT_IF keeps each predicate in the aggregate instead of the WHERE, so no
// predicate can skip files; the scan is the district either way, which is what
// a district-wide count reads regardless.
export const buildRecommendedListCountsSql = (args: {
  district: DbxDistrict
  variants: ReadonlyArray<RecommendedListCountScope>
}): DbxStatement => {
  const bag = createBag()
  const scope = buildScopeSql(bag, {
    district: args.district,
    filters: NO_FILTERS,
  })
  const hasOverlay = args.district.dataset.overlayOrgSlug !== undefined
  const columns = args.variants.map((variant, index) =>
    buildVariantColumn(bag, args.district, variant, index, hasOverlay),
  )
  const sql =
    `SELECT ${columns.join(', ')}` + ` FROM ${args.district.table} v ${scope}`
  return { sql, params: bag.params }
}

export type RecommendedListCountsBatch = {
  statement: DbxStatement
  variantIndices: number[]
}

// A large org's inlined id sets are too big to repeat across every variant in
// one statement, so pack the variants greedily into statements under the byte
// budget. Each batch is still one district scan; only an id-heavy org pays for
// a second statement.
export const buildRecommendedListCountsSqlBatches = (args: {
  district: DbxDistrict
  variants: ReadonlyArray<RecommendedListCountScope>
}): RecommendedListCountsBatch[] => {
  if (args.variants.length === 0) return []
  const hasOverlay = args.district.dataset.overlayOrgSlug !== undefined
  const batches: RecommendedListCountsBatch[] = []
  let bag = createBag()
  let scope = buildScopeSql(bag, {
    district: args.district,
    filters: NO_FILTERS,
  })
  let columns: string[] = []
  let variantIndices: number[] = []
  let statementBytes = Buffer.byteLength(
    `SELECT  FROM ${args.district.table} v ${scope}`,
    'utf8',
  )

  const flush = () => {
    if (variantIndices.length === 0) return
    batches.push({
      statement: {
        sql:
          `SELECT ${columns.join(', ')}` +
          ` FROM ${args.district.table} v ${scope}`,
        params: bag.params,
      },
      variantIndices,
    })
    bag = createBag()
    scope = buildScopeSql(bag, {
      district: args.district,
      filters: NO_FILTERS,
    })
    columns = []
    variantIndices = []
    statementBytes = Buffer.byteLength(
      `SELECT  FROM ${args.district.table} v ${scope}`,
      'utf8',
    )
  }

  for (const [variantIndex, variant] of args.variants.entries()) {
    const paramsBefore = bag.params.length
    let column = buildVariantColumn(
      bag,
      args.district,
      variant,
      columns.length,
      hasOverlay,
    )
    let columnBytes = Buffer.byteLength(column, 'utf8')
    const separatorBytes = columns.length > 0 ? 2 : 0
    if (
      columns.length > 0 &&
      statementBytes + separatorBytes + columnBytes >
        RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES
    ) {
      // Drop the trial column's bound params before flushing this batch.
      bag.params.length = paramsBefore
      flush()
      column = buildVariantColumn(
        bag,
        args.district,
        variant,
        columns.length,
        hasOverlay,
      )
      columnBytes = Buffer.byteLength(column, 'utf8')
    }
    statementBytes += (columns.length > 0 ? 2 : 0) + columnBytes
    columns.push(column)
    variantIndices.push(variantIndex)
  }
  flush()
  return batches
}
