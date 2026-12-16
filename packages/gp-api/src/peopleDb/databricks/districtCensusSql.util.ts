import { z } from 'zod'
import { filtersSchema } from '../schemas/filters.schema'
import type { SampleWeights } from '../schemas/people.schema'
import {
  buildScopeSql,
  col,
  createBag,
  currentUnitKey,
  idList,
  tractSql,
  type Bag,
  type DbxDistrict,
  type DbxScopeArgs,
  type DbxStatement,
} from './databricksVoterSql.util'
import { PEOPLE_DBX_CATALOG, PEOPLE_DBX_SCHEMA } from './peopleDbx.config'

const TABLE = (name: string): string =>
  `${PEOPLE_DBX_CATALOG}.${PEOPLE_DBX_SCHEMA}.${name}`

export const CENSUS_TABLE = TABLE('gp_api_district_census_stats')
export const DISTRICT_DEMOGRAPHICS_TABLE = TABLE(
  'gp_api_district_census_demographics',
)
export const BLOCK_GROUP_DEMOGRAPHICS_TABLE = TABLE(
  'gp_api_block_group_census_demographics',
)

const BLOCK_GROUP_GEOID_COLUMN = 'Census_Block_Group_Geoid'

// The ACS 2024 5-year counts the district/people comparison reads. Both
// demographics marts carry them under the same names: the district row
// allocates block groups by 2020 population share, so its values are
// fractional; a block group row holds the published integers.
export const ACS_COUNT_COLUMNS = {
  totalPopulation: 'total_population',
  populationUnder18: 'population_under_18',
  population65Plus: 'population_65_plus',
  populationRaceUniverse: 'population_race_universe',
  populationWhiteNh: 'population_white_nh',
  populationBlackNh: 'population_black_nh',
  populationNativeAmericanNh: 'population_native_american_nh',
  populationAsianNh: 'population_asian_nh',
  populationOtherNh: 'population_other_nh',
  populationHispanic: 'population_hispanic',
  population25Plus: 'population_25_plus',
  populationHsOrHigher: 'population_hs_or_higher',
  populationBachelorsOrHigher: 'population_bachelors_or_higher',
  households: 'households',
  ownerOccupiedHouseholds: 'owner_occupied_households',
  populationPovertyUniverse: 'population_poverty_universe',
  populationBelowPoverty: 'population_below_poverty',
  householdsIncomeUniverse: 'households_income_universe',
  householdsIncomeUnder10k: 'households_income_under_10k',
  householdsIncome10kTo15k: 'households_income_10k_to_15k',
  householdsIncome15kTo20k: 'households_income_15k_to_20k',
  householdsIncome20kTo25k: 'households_income_20k_to_25k',
  householdsIncome25kTo30k: 'households_income_25k_to_30k',
  householdsIncome30kTo35k: 'households_income_30k_to_35k',
  householdsIncome35kTo40k: 'households_income_35k_to_40k',
  householdsIncome40kTo45k: 'households_income_40k_to_45k',
  householdsIncome45kTo50k: 'households_income_45k_to_50k',
  householdsIncome50kTo60k: 'households_income_50k_to_60k',
  householdsIncome60kTo75k: 'households_income_60k_to_75k',
  householdsIncome75kTo100k: 'households_income_75k_to_100k',
  householdsIncome100kTo125k: 'households_income_100k_to_125k',
  householdsIncome125kTo150k: 'households_income_125k_to_150k',
  householdsIncome150kTo200k: 'households_income_150k_to_200k',
  householdsIncome200kPlus: 'households_income_200k_plus',
  // Adults by census sex (B01001): five bands and 65 and over, and each
  // sex's 18 and over total, which is the sum of its bands.
  populationMale18To24: 'population_male_18_to_24',
  populationMale25To34: 'population_male_25_to_34',
  populationMale35To44: 'population_male_35_to_44',
  populationMale45To54: 'population_male_45_to_54',
  populationMale55To64: 'population_male_55_to_64',
  populationMale65Plus: 'population_male_65_plus',
  populationMale18Plus: 'population_male_18_plus',
  populationFemale18To24: 'population_female_18_to_24',
  populationFemale25To34: 'population_female_25_to_34',
  populationFemale35To44: 'population_female_35_to_44',
  populationFemale45To54: 'population_female_45_to_54',
  populationFemale55To64: 'population_female_55_to_64',
  populationFemale65Plus: 'population_female_65_plus',
  populationFemale18Plus: 'population_female_18_plus',
} as const
export type AcsCountKey = keyof typeof ACS_COUNT_COLUMNS
export const ACS_COUNT_KEYS = Object.keys(ACS_COUNT_COLUMNS).filter(
  (key): key is AcsCountKey => key in ACS_COUNT_COLUMNS,
)
// Null where the Census suppressed a figure: never read as a zero.
const AcsCountsSchema = z.record(z.enum(ACS_COUNT_KEYS), z.number().nullable())
export type AcsCounts = z.infer<typeof AcsCountsSchema>

const acsColumns = (alias: string): string =>
  ACS_COUNT_KEYS.map((key) => `${alias}.${ACS_COUNT_COLUMNS[key]}`).join(', ')

// district_type here is a grain VALUE (a row like any other), not the L2
// column identifier buildScopeSql interpolates, so all three grain columns
// bind as ordinary parameters and none of them ever touch SAFE_IDENTIFIER.
export const buildDistrictCensusSql = (district: DbxDistrict): DbxStatement => {
  const bag = createBag()
  const sql =
    `SELECT district_population FROM ${CENSUS_TABLE}` +
    ` WHERE state_postal_code = ${bag.bind(district.state)}` +
    ` AND district_type = ${bag.bind(district.districtType)}` +
    ` AND district_name = ${bag.bind(district.districtName)}`
  return { sql, params: bag.params }
}

// Same key as buildDistrictCensusSql. A State district resolves to the
// mart's statewide row, which is keyed ('State', postal code) the way
// election-api names it.
export const buildDistrictCompositionSql = (
  district: DbxDistrict,
): DbxStatement => {
  const bag = createBag()
  const sql =
    `SELECT ${acsColumns('d')} FROM ${DISTRICT_DEMOGRAPHICS_TABLE} d` +
    ` WHERE d.state_postal_code = ${bag.bind(district.state)}` +
    ` AND d.district_type = ${bag.bind(district.districtType)}` +
    ` AND d.district_name = ${bag.bind(district.districtName)}`
  return { sql, params: bag.params }
}

// A census tract is the first 11 digits of a block group geoid. Weighting
// works on tracts: a block group holds too few answers to carry a weight.
export const TRACT_GEOID_LENGTH = 11

// The census's adult age bands (B01001, both sexes), youngest first.
// `minAge` is where each starts; each runs to the next one's start, and the
// last is open-ended. The voter file's exact age folds into the same bands.
export const ADULT_AGE_BANDS = [
  { key: '18to24', minAge: 18 },
  { key: '25to34', minAge: 25 },
  { key: '35to44', minAge: 35 },
  { key: '45to54', minAge: 45 },
  { key: '55to64', minAge: 55 },
  { key: '65plus', minAge: 65 },
] as const
export type AdultAgeBand = (typeof ADULT_AGE_BANDS)[number]['key']
const ADULT_AGE_BAND_KEYS = ADULT_AGE_BANDS.map(({ key }) => key)

// Oldest first, so each age takes the highest band it reaches. The band
// keys and ages are constants, never input, so they are written in.
const ageBandSql = (): string =>
  'CASE' +
  [...ADULT_AGE_BANDS]
    .reverse()
    .map(
      ({ key, minAge }) => ` WHEN ${col('Age_Int')} >= ${minAge} THEN '${key}'`,
    )
    .join('') +
  ' END'

// L2's modeled tenure. "Probable" owners count as owners because the census
// has only owner and renter.
const tenureSql = (): string =>
  `CASE WHEN ${col('Homeowner_Probability_Model')}` +
  ` IN ('Home Owner', 'Probable Home Owner') THEN 'owner'` +
  ` WHEN ${col('Homeowner_Probability_Model')} = 'Renter' THEN 'renter' END`

const genderSql = (): string =>
  `CASE WHEN ${col('Gender')} = 'M' THEN 'male'` +
  ` WHEN ${col('Gender')} = 'F' THEN 'female' END`

// L2's modeled ethnic group, folded into the census race and Hispanic
// origin categories the comparison bars use. L2 has no Native American
// group, so the census's Native American count joins 'other' on that side.
// Read only into counts and draw weights, never onto a person.
export const RACE_VALUES = [
  'white',
  'black',
  'hispanic',
  'asian',
  'other',
] as const
export type RaceValue = (typeof RACE_VALUES)[number]

const raceSql = (): string => {
  const group = col('EthnicGroups_EthnicGroup1Desc')
  return (
    `CASE WHEN ${group} = 'European' THEN 'white'` +
    ` WHEN ${group} = 'Likely African-American' THEN 'black'` +
    ` WHEN ${group} = 'Hispanic and Portuguese' THEN 'hispanic'` +
    ` WHEN ${group} = 'East and South Asian' THEN 'asian'` +
    ` WHEN ${group} = 'Other' THEN 'other' END`
  )
}

const figure = (raw: string | null | undefined): number | null => {
  if (raw == null) return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

export const mapAcsCounts = (row: ReadonlyArray<string | null>): AcsCounts =>
  AcsCountsSchema.parse(
    Object.fromEntries(
      ACS_COUNT_KEYS.map((key, index) => [key, figure(row[index])]),
    ),
  )

// A person's draw weight for a census-steered sample: the product of their
// age band, gender, tract and race factors, held within the weights' bounds. A
// value with no factor, or unknown, counts 1. Factors are bound and cast.
export const sampleWeightSql = (bag: Bag, weights: SampleWeights): string => {
  const factor = (expression: string, factors: Record<string, number>) => {
    const arms = Object.entries(factors)
      .filter(([, value]) => value !== 1)
      .map(
        ([key, value]) =>
          ` WHEN ${bag.bind(key)} THEN CAST(${bag.bind(String(value))} AS DOUBLE)`,
      )
    return arms.length === 0
      ? null
      : `CASE ${expression}${arms.join('')} ELSE 1.0 END`
  }
  const ranges = (weights.tractRanges ?? [])
    .filter(({ factor: value }) => value !== 1)
    .map(
      ({ from, to, factor: value }) =>
        ` WHEN ${tractSql()} BETWEEN ${bag.bind(from)} AND ${bag.bind(to)}` +
        ` THEN CAST(${bag.bind(String(value))} AS DOUBLE)`,
    )
  const factors = [
    factor(ageBandSql(), weights.age),
    factor(genderSql(), weights.gender),
    factor(tractSql(), weights.tract),
    ranges.length === 0 ? null : `CASE${ranges.join('')} ELSE 1.0 END`,
    factor(raceSql(), weights.race),
  ].filter((part): part is string => part !== null)
  if (factors.length === 0) return '1.0'
  const min = `CAST(${bag.bind(String(weights.minWeight))} AS DOUBLE)`
  const max = `CAST(${bag.bind(String(weights.maxWeight))} AS DOUBLE)`
  return `least(${max}, greatest(${min}, ${factors.join(' * ')}))`
}

const RespondentProfileSchema = z.object({
  ageBand: z.enum(ADULT_AGE_BAND_KEYS).nullable(),
  gender: z.enum(['male', 'female']).nullable(),
  tenure: z.enum(['owner', 'renter']).nullable(),
  race: z.enum(RACE_VALUES).nullable(),
  tract: z.string().nullable(),
})
// How many of the given people share each age band, gender, tenure, tract
// and race: counts per combination, never a person. Unknowns stay NULL.
export const buildRespondentCellsSql = (
  district: DbxDistrict,
  personIds: string[],
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({ id: { in: personIds } }),
  })
  const tract = `substr(${col(BLOCK_GROUP_GEOID_COLUMN)}, 1, ${TRACT_GEOID_LENGTH})`
  const sql =
    `SELECT ${ageBandSql()} AS age_band, ${genderSql()} AS gender,` +
    ` ${tenureSql()} AS tenure, ${tract} AS tract,` +
    ` ${raceSql()} AS race, count(*) AS respondents` +
    ` FROM ${district.table} v ${where}` +
    ' GROUP BY 1, 2, 3, 4, 5'
  return { sql, params: bag.params }
}

// How many of the people a scope matches share each age band, gender,
// tract and race: counts per combination, never a person. Unknowns stay
// NULL.
export const buildPoolCellsSql = (args: DbxScopeArgs): DbxStatement => {
  const bag = createBag()
  const sql =
    `SELECT ${ageBandSql()} AS age_band, ${genderSql()} AS gender,` +
    ` ${tractSql()} AS tract, ${raceSql()} AS race, count(*) AS people` +
    ` FROM ${args.district.table} v ${buildScopeSql(bag, args)}` +
    ' GROUP BY 1, 2, 3, 4'
  return { sql, params: bag.params }
}

// The district's people counted by age band, gender, tract and race: the
// frame a priority's answers are reweighted to. Counts per combination,
// never a person. Unknowns stay NULL.
export const buildDistrictCellsSql = (district: DbxDistrict): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({}),
  })
  const sql =
    `SELECT ${ageBandSql()} AS age_band, ${genderSql()} AS gender,` +
    ` ${tractSql()} AS tract, ${raceSql()} AS race, count(*) AS people` +
    ` FROM ${district.table} v ${where}` +
    ' GROUP BY 1, 2, 3, 4'
  return { sql, params: bag.params }
}

// One person's answer as a share of a yes: 1, 0, or between for a mixed
// answer or several answers.
export interface PersonAnswer {
  personId: string
  yes: number
}

// The given people's answers in buildDistrictCellsSql's cells: per
// combination, how many answered and how many yeses they add up to. Each
// person's yes rides in on the id list it shares with others of the same
// value, so only the sums come back, never a person.
export const buildAnswerCellsSql = (
  district: DbxDistrict,
  answers: PersonAnswer[],
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({
      id: { in: answers.map(({ personId }) => personId) },
    }),
  })
  const byYes = new Map<number, string[]>()
  for (const { personId, yes } of answers) {
    if (yes === 0) continue
    const ids = byYes.get(yes) ?? []
    ids.push(personId)
    byYes.set(yes, ids)
  }
  const arms = [...byYes]
    .map(
      ([yes, ids]) =>
        ` WHEN ${col('id')} IN (${idList(ids)})` +
        ` THEN CAST(${bag.bind(String(yes))} AS DOUBLE)`,
    )
    .join('')
  const yesSql = arms === '' ? '0.0' : `CASE${arms} ELSE 0.0 END`
  const sql =
    `SELECT ${ageBandSql()} AS age_band, ${genderSql()} AS gender,` +
    ` ${tractSql()} AS tract, ${raceSql()} AS race,` +
    ` sum(${yesSql}) AS yes, count(*) AS answers` +
    ` FROM ${district.table} v ${where}` +
    ' GROUP BY 1, 2, 3, 4'
  return { sql, params: bag.params }
}

// How many of each theme's people fall in each of buildDistrictCellsSql's
// cells, one column per theme in the order given. Only the counts come
// back, never a person.
export const buildThemeCellsSql = (
  district: DbxDistrict,
  themes: string[][],
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({
      id: { in: [...new Set(themes.flat())] },
    }),
  })
  const counts = themes
    .map((people, index) =>
      people.length === 0
        ? `0 AS theme_${index}`
        : `sum(CASE WHEN ${col('id')} IN (${idList(people)})` +
          ` THEN 1 ELSE 0 END) AS theme_${index}`,
    )
    .join(', ')
  const sql =
    `SELECT ${ageBandSql()} AS age_band, ${genderSql()} AS gender,` +
    ` ${tractSql()} AS tract, ${raceSql()} AS race, ${counts}` +
    ` FROM ${district.table} v ${where}` +
    ' GROUP BY 1, 2, 3, 4'
  return { sql, params: bag.params }
}

// Adults per tract, over the block groups the district's people live in.
// A block group straddling the district line counts whole: the district
// mart's own split is not published per block group.
export const buildDistrictTractAdultsSql = (
  district: DbxDistrict,
): DbxStatement => {
  const bag = createBag()
  const geoid = col(BLOCK_GROUP_GEOID_COLUMN)
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({}),
  })
  const sql =
    `SELECT substr(bg.block_group_geoid, 1, ${TRACT_GEOID_LENGTH}) AS tract,` +
    ' sum(bg.total_population - bg.population_under_18) AS adults' +
    ` FROM ${BLOCK_GROUP_DEMOGRAPHICS_TABLE} bg` +
    ' WHERE bg.block_group_geoid IN (' +
    `SELECT DISTINCT ${geoid} FROM ${district.table} v ${where}` +
    ` AND ${geoid} IS NOT NULL)` +
    ' GROUP BY 1'
  return { sql, params: bag.params }
}

const RespondentCellSchema = RespondentProfileSchema.extend({
  count: z.number().int().positive(),
})
export type RespondentCell = z.infer<typeof RespondentCellSchema>

const DistrictCellSchema = RespondentProfileSchema.omit({
  tenure: true,
}).extend({ count: z.number().int().positive() })
export type DistrictCell = z.infer<typeof DistrictCellSchema>

export const mapDistrictCells = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): DistrictCell[] =>
  rows.map(([ageBand, gender, tract, race, people]) =>
    DistrictCellSchema.parse({
      ageBand,
      gender,
      tract,
      race,
      count: Number(people),
    }),
  )

const AnswerCellSchema = DistrictCellSchema.extend({
  yes: z.number().nonnegative(),
})
export type AnswerCell = z.infer<typeof AnswerCellSchema>

export const mapAnswerCells = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): AnswerCell[] =>
  rows.map(([ageBand, gender, tract, race, yes, answers]) =>
    AnswerCellSchema.parse({
      ageBand,
      gender,
      tract,
      race,
      yes: Number(yes),
      count: Number(answers),
    }),
  )

const ThemeCellSchema = DistrictCellSchema.omit({ count: true }).extend({
  themes: z.array(z.number().int().nonnegative()),
})
export type ThemeCell = z.infer<typeof ThemeCellSchema>

export const mapThemeCells = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): ThemeCell[] =>
  rows.map(([ageBand, gender, tract, race, ...themes]) =>
    ThemeCellSchema.parse({
      ageBand,
      gender,
      tract,
      race,
      themes: themes.map(Number),
    }),
  )

export interface DistrictCells {
  // Null when the mart has no row for the district.
  district: AcsCounts | null
  cells: DistrictCell[]
  // Adults per tract from the block groups; empty when that read failed, so
  // the frame keeps the voter file's tracts.
  tractAdults: Map<string, number>
}

export interface WeightingInputs {
  // Null when the mart has no row for the district.
  district: AcsCounts | null
  cells: RespondentCell[]
  tractAdults: Map<string, number>
}

export const mapRespondentCells = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): RespondentCell[] =>
  rows.map(([ageBand, gender, tenure, tract, race, respondents]) =>
    RespondentCellSchema.parse({
      ageBand,
      gender,
      tenure,
      tract,
      race,
      count: Number(respondents),
    }),
  )

export const mapTractAdults = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): Map<string, number> =>
  new Map(
    rows.flatMap(([tract, adults]): Array<[string, number]> => {
      const value = figure(adults)
      return tract && value !== null && value > 0 ? [[tract, value]] : []
    }),
  )

// The grid squares the people of the given tracts live in: square indexes
// only, never a person or an address.
export const buildTractGridCellsSql = (
  district: DbxDistrict,
  tracts: string[],
  cellDegrees: number,
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({}),
  })
  const lat = `CAST(${col('Residence_Addresses_Latitude')} AS DOUBLE)`
  const lng = `CAST(${col('Residence_Addresses_Longitude')} AS DOUBLE)`
  // A server constant, never input, so it is written into the statement.
  const size = Number(cellDegrees).toString()
  const tract = `substr(${col(BLOCK_GROUP_GEOID_COLUMN)}, 1, ${TRACT_GEOID_LENGTH})`
  const sql =
    `SELECT DISTINCT floor(${lat} / ${size}) AS grid_row,` +
    ` floor(${lng} / ${size}) AS grid_col` +
    ` FROM ${district.table} v ${where}` +
    ` AND ${tract} IN (${tracts.map((t) => bag.bind(t)).join(', ')})` +
    ` AND ${lat} IS NOT NULL AND ${lng} IS NOT NULL`
  return { sql, params: bag.params }
}

// Cells per side of the square a bubble map judges a lone cell by and
// sums unheard residents on: five tenth-mile cells, about half a mile.
export const PLACE_AREA_CELLS = 5

// The most squares of unheard residents one map sends. A district with
// more half-mile squares nobody was heard in sends them on squares 2, 4,
// ... 64 times wider, the first that fits, so a statewide district stays a
// few dozen kilobytes.
export const MAX_UNHEARD_AREAS = 1000
const UNHEARD_AREA_SCALES = [1, 2, 4, 8, 16, 32, 64]

// Per grid cell of the district holding any of the given people: how many
// of them live in it, and both over the half-mile square (PLACE_AREA_CELLS
// cells) around it. Its residents include its part, by residents, of the
// square's cells holding none of them, so any cluster of cells on the map
// is weighed against everyone who lives where it sits, however the map
// groups them. A square holding none of them comes as its residents alone
// (widened until at most MAX_UNHEARD_AREAS squares). `grain` is the row's
// cells per side. Only cell indexes and counts leave the warehouse: a
// person's id or point never does, and an unheard square carries
// residents only. The totals the shares divide by count every cell once.
export const buildPlaceBubblesSql = (
  district: DbxDistrict,
  personIds: string[],
  cellDegrees: number,
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({}),
  })
  const lat = `CAST(${col('Residence_Addresses_Latitude')} AS DOUBLE)`
  const lng = `CAST(${col('Residence_Addresses_Longitude')} AS DOUBLE)`
  // Server constants, never input, so they are written into the statement.
  const size = Number(cellDegrees).toString()
  const area = PLACE_AREA_CELLS.toString()
  const scales = UNHEARD_AREA_SCALES.map((f) => `(${f})`).join(', ')
  const sql =
    'WITH cells AS (' +
    `SELECT floor(${lat} / ${size}) AS grid_row,` +
    ` floor(${lng} / ${size}) AS grid_col, count(*) AS residents,` +
    ` sum(CASE WHEN ${col('id')} IN (${idList(personIds)})` +
    ' THEN 1 ELSE 0 END) AS people' +
    ` FROM ${district.table} v ${where}` +
    ` AND ${lat} IS NOT NULL AND ${lng} IS NOT NULL` +
    ` AND ${lat} <> 0 AND ${lng} <> 0` +
    ' GROUP BY 1, 2),' +
    ' totals AS (SELECT sum(people) AS all_people,' +
    ' sum(residents) AS all_residents FROM cells),' +
    ` areas AS (SELECT floor(grid_row / ${area}) AS area_row,` +
    ` floor(grid_col / ${area}) AS area_col,` +
    ' sum(people) AS area_people, sum(residents) AS area_residents,' +
    ' sum(CASE WHEN people > 0 THEN residents ELSE 0 END)' +
    ' AS heard_residents FROM cells GROUP BY 1, 2),' +
    ' scales AS (SELECT s.f, count(DISTINCT floor(a.area_row / s.f),' +
    ' floor(a.area_col / s.f)) AS squares' +
    ` FROM areas a CROSS JOIN (VALUES ${scales}) AS s(f)` +
    ' WHERE a.area_people = 0 GROUP BY s.f),' +
    ' scale AS (SELECT coalesce(min(CASE WHEN squares <=' +
    ` ${MAX_UNHEARD_AREAS} THEN f END), max(f)) AS f FROM scales),` +
    ' heard AS (SELECT c.grid_row, c.grid_col, 1 AS grain, c.people,' +
    ' c.residents * a.area_residents / a.heard_residents AS residents,' +
    ' a.area_people, a.area_residents FROM cells c' +
    ` JOIN areas a ON a.area_row = floor(c.grid_row / ${area})` +
    ` AND a.area_col = floor(c.grid_col / ${area}) WHERE c.people > 0),` +
    ' unheard AS (SELECT floor(a.area_row / s.f) AS grid_row,' +
    ' floor(a.area_col / s.f) AS grid_col,' +
    ` ${area} * s.f AS grain, 0 AS people,` +
    ' sum(a.area_residents) AS residents,' +
    ' CAST(NULL AS BIGINT) AS area_people,' +
    ' CAST(NULL AS BIGINT) AS area_residents' +
    ' FROM areas a CROSS JOIN scale s WHERE a.area_people = 0' +
    ' GROUP BY 1, 2, 3)' +
    ' SELECT x.grid_row, x.grid_col, x.grain, x.people, x.residents,' +
    ' x.area_people, x.area_residents, t.all_people, t.all_residents' +
    ' FROM (SELECT * FROM heard UNION ALL SELECT * FROM unheard) x' +
    ' CROSS JOIN totals t'
  return { sql, params: bag.params }
}

export interface PlaceBubbleCell {
  row: number
  col: number
  // Cells per side: 1 for a cell with people, wider for unheard residents.
  grain: number
  people: number
  share: number
  districtShare: number
  areaShare?: number
  areaDistrictShare?: number
}

// Reads only the cell and its counts, by position, and only whole cell
// indexes, so a changed statement that returned a point or anything else
// could never send it on. A row with no people must be a square of at
// least PLACE_AREA_CELLS cells, so it never marks one cell as unheard.
export const mapPlaceBubbles = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): PlaceBubbleCell[] =>
  rows.flatMap(
    ([
      row,
      column,
      grainRaw,
      people,
      residents,
      areaPeople,
      areaResidents,
      allPeople,
      allResidents,
    ]) => {
      const r = figure(row)
      const c = figure(column)
      const grain = figure(grainRaw)
      const count = figure(people)
      const here = figure(residents)
      const everyone = figure(allPeople)
      const district = figure(allResidents)
      if (
        r === null ||
        c === null ||
        grain === null ||
        count === null ||
        here === null ||
        everyone === null ||
        district === null ||
        !Number.isInteger(r) ||
        !Number.isInteger(c) ||
        !Number.isInteger(grain) ||
        !Number.isInteger(count) ||
        count < 0 ||
        here <= 0 ||
        everyone <= 0 ||
        district <= 0
      ) {
        return []
      }
      if (count === 0) {
        return grain >= PLACE_AREA_CELLS
          ? [
              {
                row: r,
                col: c,
                grain,
                people: 0,
                share: 0,
                districtShare: here / district,
              },
            ]
          : []
      }
      const nearPeople = figure(areaPeople)
      const nearResidents = figure(areaResidents)
      if (grain !== 1) return []
      return [
        {
          row: r,
          col: c,
          grain,
          people: count,
          share: count / everyone,
          districtShare: here / district,
          ...(nearPeople !== null &&
          nearResidents !== null &&
          nearPeople >= count &&
          nearResidents >= here
            ? {
                areaShare: nearPeople / everyone,
                areaDistrictShare: nearResidents / district,
              }
            : {}),
        },
      ]
    },
  )

// Per tract, what its name is worked out from: the mean of its residents'
// points, rounded to about 100m, and the street most of them live on, from
// the parsed street name and designator counted per tract. Aggregates only,
// never a person or an address line.
export const buildTractPlacesSql = (
  district: DbxDistrict,
  tracts: string[],
): DbxStatement => {
  const bag = createBag()
  const where = buildScopeSql(bag, {
    district,
    filters: filtersSchema.parse({}),
  })
  const lat = `CAST(${col('Residence_Addresses_Latitude')} AS DOUBLE)`
  const lng = `CAST(${col('Residence_Addresses_Longitude')} AS DOUBLE)`
  const street = `trim(${col('Residence_Addresses_StreetName')})`
  const designator = `trim(${col('Residence_Addresses_Designator')})`
  const tract = `substr(${col(BLOCK_GROUP_GEOID_COLUMN)}, 1, ${TRACT_GEOID_LENGTH})`
  const sql =
    'WITH people AS (' +
    `SELECT ${tract} AS tract, ${lat} AS lat, ${lng} AS lng,` +
    ` ${street} AS street, ${designator} AS designator` +
    ` FROM ${district.table} v ${where}` +
    ` AND ${tract} IN (${tracts.map((t) => bag.bind(t)).join(', ')})),` +
    ' points AS (SELECT tract, round(avg(lat), 3) AS lat,' +
    ' round(avg(lng), 3) AS lng FROM people' +
    ' WHERE lat IS NOT NULL AND lng IS NOT NULL AND lat <> 0 AND lng <> 0' +
    ' GROUP BY tract),' +
    ' streets AS (SELECT tract, street, designator, row_number() OVER' +
    ' (PARTITION BY tract ORDER BY count(*) DESC, street, designator) AS street_rank' +
    " FROM people WHERE street IS NOT NULL AND street <> ''" +
    ' GROUP BY tract, street, designator),' +
    ' tracts AS (SELECT DISTINCT tract FROM people WHERE tract IS NOT NULL)' +
    ' SELECT t.tract, p.lat, p.lng, s.street, s.designator FROM tracts t' +
    ' LEFT JOIN points p ON p.tract = t.tract' +
    ' LEFT JOIN streets s ON s.tract = t.tract AND s.street_rank = 1'
  return { sql, params: bag.params }
}

export interface TractPlace {
  tract: string
  // Null when none of the tract's residents has a point.
  point: { lat: number; lng: number } | null
  street: string | null
  designator: string | null
}

export const mapTractPlaces = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): TractPlace[] =>
  rows.flatMap(([tract, lat, lng, street, designator]) => {
    if (!tract) return []
    const latitude = figure(lat)
    const longitude = figure(lng)
    return [
      {
        tract,
        point:
          latitude === null || longitude === null
            ? null
            : { lat: latitude, lng: longitude },
        street: street || null,
        designator: designator || null,
      },
    ]
  })

export const mapGridCells = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): Array<{ row: number; col: number }> =>
  rows.flatMap(([row, column]) => {
    const r = figure(row)
    const c = figure(column)
    return r === null || c === null ? [] : [{ row: r, col: c }]
  })

// One group a civic panel is short of, in the cells above, for reaching the
// residents its texts could not.
export type ReachGroupCell =
  | { kind: 'age'; band: AdultAgeBand }
  | { kind: 'gender'; value: 'male' | 'female' }
  | { kind: 'race'; value: Exclude<RaceValue, 'other'> }
  | { kind: 'tract'; tract: string }
  | { kind: 'precinct'; county: string; precinct: string }

// Who a text cannot reach (no cell phone on file), and of them who a call
// can (a landline).
export type ReachChannelCell = 'door' | 'phone'

const reachGroupSql = (bag: Bag, group: ReachGroupCell): string => {
  switch (group.kind) {
    case 'age':
      return `${ageBandSql()} = ${bag.bind(group.band)}`
    case 'gender':
      return `${genderSql()} = ${bag.bind(group.value)}`
    case 'race':
      return `${raceSql()} = ${bag.bind(group.value)}`
    case 'tract':
      return `${tractSql()} = ${bag.bind(group.tract)}`
    case 'precinct':
      return (
        `${col('County')} = ${bag.bind(group.county)}` +
        ` AND ${col('Precinct')} = ${bag.bind(group.precinct)}`
      )
  }
}

const noCellSql = (): string =>
  `${col('VoterTelephones_CellPhoneFormatted')} IS NULL`
const hasLandlineSql = (): string =>
  `${col('VoterTelephones_LandlineFormatted')} IS NOT NULL`

const reachWhere = (
  bag: Bag,
  args: {
    district: DbxDistrict
    group: ReachGroupCell
    excludeIds: readonly string[]
  },
): string => {
  const parts = [
    buildScopeSql(bag, {
      district: args.district,
      filters: filtersSchema.parse({}),
    }),
    `AND ${reachGroupSql(bag, args.group)}`,
  ]
  if (args.excludeIds.length > 0) {
    parts.push(`AND ${col('id')} NOT IN (${idList(args.excludeIds)})`)
  }
  return parts.join(' ')
}

// The people in a group a text cannot reach, for a door or call list: no
// cell phone on file, and for a call a landline. Leaves out `excludeIds`
// (the civic panel's members and who left it). In a fixed order, so the
// same group cut to `limit` takes the same people.
export const buildReachPeopleSql = (args: {
  district: DbxDistrict
  group: ReachGroupCell
  channel: ReachChannelCell
  excludeIds: readonly string[]
  limit: number
}): DbxStatement => {
  const bag = createBag()
  const channel =
    args.channel === 'door'
      ? noCellSql()
      : `${noCellSql()} AND ${hasLandlineSql()}`
  const sql =
    `SELECT ${col('id')} AS id FROM ${args.district.table} v` +
    ` ${reachWhere(bag, args)} AND ${channel}` +
    ` ORDER BY xxhash64(${col('id')}), ${col('id')}` +
    ` LIMIT ${bag.bind(Math.max(1, Math.trunc(args.limit)), 'INT')}`
  return { sql, params: bag.params }
}

// How many homes in a group have no cell phone on file, how many of those
// have a landline, and how many homes it has: counts of homes, never a
// person.
export const buildReachHomesSql = (args: {
  district: DbxDistrict
  group: ReachGroupCell
  excludeIds: readonly string[]
}): DbxStatement => {
  const bag = createBag()
  const home = currentUnitKey()
  const sql =
    `SELECT count(DISTINCT CASE WHEN ${noCellSql()} THEN ${home} END)` +
    ` AS no_cell, count(DISTINCT CASE WHEN ${noCellSql()}` +
    ` AND ${hasLandlineSql()} THEN ${home} END) AS landline,` +
    ` count(DISTINCT ${home}) AS homes` +
    ` FROM ${args.district.table} v ${reachWhere(bag, args)}`
  return { sql, params: bag.params }
}

export interface ReachHomes {
  noCell: number
  landline: number
  homes: number
}

export const mapReachHomes = (
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
): ReachHomes => ({
  noCell: Number(rows[0]?.[0] ?? 0),
  landline: Number(rows[0]?.[1] ?? 0),
  homes: Number(rows[0]?.[2] ?? 0),
})
