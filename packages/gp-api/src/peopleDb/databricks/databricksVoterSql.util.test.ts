import { describe, expect, it } from 'vitest'
import {
  HOUSEHOLD_KEY_RESIDENCE_COLUMNS,
  PeopleFiltersSchema,
} from '@goodparty_org/contracts'
import { filtersSchema, type FilterData } from '../schemas/filters.schema'
import { ALL_KNOWN_PARTY_VALUES } from '../utils/politicalParty.rules'
import { PEOPLE_DBX_CATALOG, PEOPLE_DBX_SCHEMA } from './peopleDbx.config'
import {
  buildAggregatesSql,
  buildListDetailAggregatesSql,
  buildCountSql,
  buildCsvSql,
  buildFilterSetCountsSql,
  buildFilterSetHouseholdCountsSql,
  buildOverlapCountSql,
  buildPageSql,
  buildPrecinctsSql,
  buildSampleSql,
  buildScopeSql,
  buildSearchSql,
  buildVoterFiltersSql,
  buildPersonSql,
  buildDoorKnockingEvaluateSql,
  buildDoorKnockingResidentsSql,
  buildPackSql,
  contactOverlayTable,
  createBag,
  MAX_PRECINCT_OPTIONS,
  peopleTable,
  type DbxDistrict,
} from './databricksVoterSql.util'
import { buildDistrictStatsSql } from './databricksDistrictStatsSql.util'
import { buildRankPrecinctsSql } from './databricksRecommendedListsSql.util'

const VOTERS_TABLE = 'goodparty_data_catalog.mart_gp_api.gp_api_voters'
const CONSTITUENTS_TABLE =
  'goodparty_data_catalog.mart_gp_api.gp_api_constituents'

const CONGRESSIONAL: DbxDistrict = {
  districtId: '635757db-0000-0000-0000-000000000000',
  state: 'CA',
  districtType: 'US_Congressional_District',
  districtName: '29',
  useVoterOnlyPath: false,
  dataset: { base: 'voters' },
  table: VOTERS_TABLE,
}

const STATEWIDE: DbxDistrict = {
  districtId: 'aaaaaaaa-0000-0000-0000-000000000000',
  state: 'CA',
  districtType: 'State',
  districtName: 'CA',
  useVoterOnlyPath: true,
  dataset: { base: 'voters' },
  table: VOTERS_TABLE,
}

const noFilters = (): FilterData => filtersSchema.parse({})

const parseFilters = (
  filters: Record<string, boolean | string[] | Record<string, unknown>>,
): FilterData => filtersSchema.parse(filters)

describe('buildScopeSql', () => {
  it('scopes on the voter row L2 district column, not the junction', () => {
    const bag = createBag()
    const sql = buildScopeSql(bag, {
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql).toBe(
      'WHERE v.`State` = :p0 AND v.`US_Congressional_District` = :p1',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: 'CA', type: 'STRING' },
      { name: 'p1', value: '29', type: 'STRING' },
    ])
  })

  it('never joins the district-voter junction table', () => {
    const { sql } = buildCountSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql.toLowerCase()).not.toContain('districtvoter')
    expect(sql.toLowerCase()).not.toContain('join')
  })

  // The service principal's grant is scoped to the mart_gp_api schema. Any
  // other table name reaching a query is a permission error in production, so
  // pin the whole builder surface to the one people table the district names.
  it('only ever names the people table the district resolved to', () => {
    const scope = { district: CONGRESSIONAL, filters: noFilters() }
    const statements = [
      buildCountSql(scope),
      buildAggregatesSql(scope),
      buildListDetailAggregatesSql(scope),
      buildPageSql({ ...scope, columns: ['id'], take: 1, skip: 0 }),
      buildOverlapCountSql({ ...scope, savedFilterSets: [] }),
      buildCsvSql(scope),
    ]

    const qualified = new RegExp(
      `${PEOPLE_DBX_CATALOG}\\.${PEOPLE_DBX_SCHEMA}\\.[A-Za-z0-9_]+`,
      'g',
    )
    for (const { sql } of statements) {
      const tables = sql.match(qualified) ?? []
      expect(new Set(tables).size).toBeLessThanOrEqual(1)
      for (const table of tables) {
        expect(table).toBe(VOTERS_TABLE)
      }
    }
  })

  it('drops the district predicate for a state-named State district', () => {
    const bag = createBag()
    const sql = buildScopeSql(bag, {
      district: STATEWIDE,
      filters: noFilters(),
    })

    expect(sql).toBe('WHERE v.`State` = :p0')
    expect(bag.params).toEqual([{ name: 'p0', value: 'CA', type: 'STRING' }])
  })

  it('keeps the state predicate on every query', () => {
    const bag = createBag()
    const withFilters = buildScopeSql(bag, {
      district: CONGRESSIONAL,
      filters: parseFilters({ hasCellPhone: true }),
      search: 'smith',
    })

    expect(withFilters.startsWith('WHERE v.`State` = :p0 AND')).toBe(true)
    expect(bag.params[0]).toEqual({ name: 'p0', value: 'CA', type: 'STRING' })
  })
})

describe('buildSearchSql', () => {
  it('matches a 10-digit phone against both formatted columns', () => {
    const bag = createBag()

    expect(buildSearchSql(bag, '4155551234', CONGRESSIONAL)).toBe(
      '(v.`VoterTelephones_CellPhoneFormatted` = :p0' +
        ' OR v.`VoterTelephones_LandlineFormatted` = :p0)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: '(415) 555-1234', type: 'STRING' },
    ])
  })

  it('strips a leading 1 from an 11-digit phone', () => {
    const bag = createBag()
    buildSearchSql(bag, '14155551234', CONGRESSIONAL)

    expect(bag.params.map(({ value }) => value)).toEqual(['(415) 555-1234'])
  })

  it('treats a 9-digit number as a name token, not a phone', () => {
    const bag = createBag()
    const sql = buildSearchSql(bag, '415555123', CONGRESSIONAL)

    expect(sql).toContain('lower(v.`FirstName`) LIKE :p0')
    expect(bag.params.map(({ value }) => value)).toEqual(['%415555123%'])
  })

  it('uses an infix pattern for tokens of three or more chars', () => {
    const bag = createBag()

    expect(buildSearchSql(bag, 'smith', CONGRESSIONAL)).toBe(
      "(lower(v.`FirstName`) LIKE :p0 ESCAPE '\\\\'" +
        " OR lower(v.`LastName`) LIKE :p0 ESCAPE '\\\\')",
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: '%smith%', type: 'STRING' },
    ])
  })

  it('anchors tokens of one or two chars to a prefix', () => {
    const bag = createBag()
    const sql = buildSearchSql(bag, 'li', CONGRESSIONAL)

    expect(sql).toContain('LIKE :p0')
    expect(bag.params.map(({ value }) => value)).toEqual(['li%'])
  })

  it('AND-joins multiple tokens, each matching either name column', () => {
    const bag = createBag()
    const sql = buildSearchSql(bag, 'jane doe', CONGRESSIONAL) ?? ''

    expect(bag.params.map(({ value }) => value)).toEqual(['%jane%', '%doe%'])
    expect(sql).toContain(':p0')
    expect(sql).toContain(':p1')
    expect(sql.split(' AND ')).toHaveLength(2)
  })

  it('escapes LIKE metacharacters so they cannot widen the match', () => {
    const underscore = createBag()
    buildSearchSql(underscore, 'a_b', CONGRESSIONAL)
    const percent = createBag()
    buildSearchSql(percent, 'a%b', CONGRESSIONAL)

    expect(underscore.params.map(({ value }) => value)).toEqual(['%a\\_b%'])
    expect(percent.params.map(({ value }) => value)).toEqual(['%a\\%b%'])
  })

  it('escapes a backslash in the token', () => {
    const bag = createBag()
    buildSearchSql(bag, 'a\\b', CONGRESSIONAL)

    expect(bag.params.map(({ value }) => value)).toEqual(['%a\\\\b%'])
  })

  it('returns null for blank input', () => {
    const bag = createBag()

    expect(buildSearchSql(bag, '   ', CONGRESSIONAL)).toBeNull()
    expect(bag.params).toEqual([])
  })
})

// Nothing a caller supplies is spliced into the statement, which is a stronger
// property than escaping it correctly: a quote or a backslash reaches the
// warehouse as a bound VALUE, and the statement text never carries it at all.
describe('caller values are bound, never spliced into the SQL', () => {
  it('binds a quoted search term instead of escaping it', () => {
    const bag = createBag()
    const sql = buildSearchSql(bag, "O'Brien", CONGRESSIONAL) ?? ''

    expect(sql).toContain('lower(v.`FirstName`) LIKE :p0')
    expect(sql).not.toContain("O'Brien")
    expect(sql).not.toContain('brien')
    expect(bag.params).toEqual([
      { name: 'p0', value: "%o'brien%", type: 'STRING' },
    ])
  })

  it('binds a backslash search term instead of escaping it', () => {
    const bag = createBag()
    const sql = buildSearchSql(bag, 'a\\b\\c', CONGRESSIONAL) ?? ''

    expect(sql).toContain('lower(v.`FirstName`) LIKE :p0')
    expect(sql).not.toContain('a\\')
    // The only doubling left is the LIKE escape, which is pattern semantics
    // rather than SQL quoting, and it happens inside the bound value.
    expect(bag.params).toEqual([
      { name: 'p0', value: '%a\\\\b\\\\c%', type: 'STRING' },
    ])
  })

  it('binds a district name carrying a quote, verbatim', () => {
    const bag = createBag()
    const sql = buildScopeSql(bag, {
      district: { ...CONGRESSIONAL, districtName: "O'Brien Township" },
      filters: noFilters(),
    })

    expect(sql).toBe(
      'WHERE v.`State` = :p0 AND v.`US_Congressional_District` = :p1',
    )
    expect(sql).not.toContain("O'Brien")
    expect(bag.params).toEqual([
      { name: 'p0', value: 'CA', type: 'STRING' },
      { name: 'p1', value: "O'Brien Township", type: 'STRING' },
    ])
  })
})

describe('buildVoterFiltersSql', () => {
  // Every key the contract accepts has to translate: a missing switch case
  // would silently drop the filter and widen the audience, which is the one
  // failure mode this path can have that nobody sees.
  it('emits a clause for every PeopleFilters key', () => {
    const sample: Record<string, boolean | string[] | Record<string, unknown>> =
      {
        hasCellPhone: true,
        hasLandline: true,
        hasAnyPhone: true,
        hasAddress: true,
        hasEmail: true,
        id: { in: ['11111111-1111-1111-1111-111111111111'] },
        maritalStatus: { in: ['Married'] },
        veteranStatus: { in: ['Yes'] },
        educationLevel: { in: ['College Degree'] },
        ethnicity: { in: ['European'] },
        businessOwner: { in: ['Yes'] },
        presenceOfChildren: { in: ['Yes'] },
        homeowner: { in: ['Yes'] },
        gender: { in: ['F'] },
        voterStatus: { in: ['Super'] },
        earlyVoteStatus: { in: ['Likely'] },
        politicalParty: { in: ['Democratic'] },
        language: { in: ['English'] },
        estimatedIncomeAmountInt: { gte: 50000 },
        ageInt: { gte: 30 },
        precinct: { in: ['ORANGE|711'] },
        ideology: { in: ['Conservative'] },
        independentAffinity: { in: ['Yes'] },
        votedInElection: { in: ['No'] },
        votedInElectionReportedIds: {
          in: ['0b3f1c1e-8f7a-4c1b-9d2e-3a4b5c6d7e8f'],
        },
        source: ['imported'],
      }

    expect(Object.keys(sample).sort()).toEqual(
      Object.keys(PeopleFiltersSchema.shape).sort(),
    )
    for (const [key, value] of Object.entries(sample)) {
      // Applied inside votedInElection; alone it constrains nothing.
      if (key === 'votedInElectionReportedIds') continue
      expect(
        buildVoterFiltersSql(createBag(), parseFilters({ [key]: value })),
      ).not.toBeNull()
    }
  })

  // 'Yes' (the Homeowner pill's wire value) folds Probable Home Owner in
  // (ENG-10947), so it maps to both L2 values rather than one.
  it('maps homeowner display values to their L2 values', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ homeowner: { in: ['Yes'] } }),
    )

    expect(sql).toBe('v.`Homeowner_Probability_Model` IN (:p0, :p1)')
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Home Owner', type: 'STRING' },
      { name: 'p1', value: 'Probable Home Owner', type: 'STRING' },
    ])
  })

  it('treats an Unknown selection as a null check', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ gender: { in: ['Unknown'] } }),
    )

    expect(sql).toBe('v.`Gender` IS NULL')
    expect(bag.params).toEqual([])
  })

  it('ORs the null branch when Unknown is mixed with real values', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ gender: { in: ['F', 'Unknown'] } }),
    )

    expect(sql).toBe('(v.`Gender` IN (:p0) OR v.`Gender` IS NULL)')
    expect(bag.params).toEqual([{ name: 'p0', value: 'F', type: 'STRING' }])
  })

  it('maps the ideology vocabulary straight onto hf_ideology_general', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ ideology: { in: ['Conservative', 'Liberal'] } }),
    )

    expect(sql).toBe('v.`hf_ideology_general` IN (:p0, :p1)')
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Conservative', type: 'STRING' },
      { name: 'p1', value: 'Liberal', type: 'STRING' },
    ])
  })

  // The column is 40% NULL, so Unknown is a large real segment. Dropping it
  // would silently return the complement of what was asked for.
  it('resolves an ideology Unknown selection to IS NULL', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ ideology: { in: ['Unknown'] } }),
    )

    expect(sql).toBe('v.`hf_ideology_general` IS NULL')
    expect(bag.params).toEqual([])
  })

  it('ORs the ideology null branch when Unknown is mixed in', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ ideology: { in: ['Moderate', 'Unknown'] } }),
    )

    expect(sql).toBe(
      '(v.`hf_ideology_general` IN (:p0)' +
        ' OR v.`hf_ideology_general` IS NULL)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Moderate', type: 'STRING' },
    ])
  })

  // A non-nullable BOOLEAN column: a presence check would match the whole
  // file, so this has to compile to a boolean comparison instead.
  it('compares independentAffinity against a boolean literal', () => {
    const yesBag = createBag()
    expect(
      buildVoterFiltersSql(
        yesBag,
        parseFilters({ independentAffinity: { eq: 'Yes' } }),
      ),
    ).toBe('v.`Voter_Independent_Affinity` = TRUE')
    expect(yesBag.params).toEqual([])

    const noBag = createBag()
    expect(
      buildVoterFiltersSql(
        noBag,
        parseFilters({ independentAffinity: { eq: 'No' } }),
      ),
    ).toBe('v.`Voter_Independent_Affinity` = FALSE')
    expect(noBag.params).toEqual([])
  })

  it("reads the campaign's experiment column when one is given", () => {
    expect(
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ independentAffinity: { eq: 'Yes' } }),
        undefined,
        undefined,
        'Indep_Openness_DOnly_Inc',
      ),
    ).toBe('v.`Indep_Openness_DOnly_Inc` = TRUE')
  })

  it('scopes to the experiment column on voters but never on constituents', () => {
    const filters = parseFilters({ independentAffinity: { eq: 'Yes' } })
    const scope = (dataset: DbxDistrict['dataset']) =>
      buildScopeSql(createBag(), {
        district: { ...CONGRESSIONAL, dataset },
        filters,
        affinityColumn: 'Indep_Openness_Haystaq',
      })
    expect(scope({ base: 'voters' })).toContain(
      'v.`Indep_Openness_Haystaq` = TRUE',
    )
    // The experiment columns exist only on the voter table.
    expect(scope({ base: 'constituents' })).toContain(
      'v.`Voter_Independent_Affinity` = TRUE',
    )
    expect(scope({ base: 'constituents' })).not.toContain('Indep_Openness')
  })

  it('refuses an affinity column outside the allowlist', () => {
    expect(() =>
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ independentAffinity: { eq: 'Yes' } }),
        undefined,
        undefined,
        // @ts-expect-error -- an identifier that is not an affinity column
        'Voter_Status; DROP TABLE x',
      ),
    ).toThrow()
  })

  it('emits no independentAffinity clause when both values are selected', () => {
    expect(
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ independentAffinity: { in: ['Yes', 'No'] } }),
      ),
    ).toBeNull()
  })

  describe('votedInElection', () => {
    const REPORTED = '0b3f1c1e-8f7a-4c1b-9d2e-3a4b5c6d7e8f'

    it('Yes is membership in the L2 table when the campaign recorded nobody', () => {
      const bag = createBag()
      expect(
        buildVoterFiltersSql(
          bag,
          parseFilters({ votedInElection: { eq: 'Yes' } }),
        ),
      ).toBe(
        'v.`id` IN (SELECT /*+ MERGE(eav) */ eav.id FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav)',
      )
      expect(bag.params).toEqual([])
    })

    it('Yes ORs the campaign-recorded voters into the L2 table', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({
            votedInElection: { eq: 'Yes' },
            votedInElectionReportedIds: { in: [REPORTED] },
          }),
        ),
      ).toBe(
        "(v.`id` IN (SELECT /*+ MERGE(eav) */ eav.id FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav) OR v.`id` IN ('" +
          REPORTED +
          "'))",
      )
    })

    // NOT EXISTS, not NOT IN: a null-aware anti join can only broadcast, which
    // is what ran an executor out of memory (ENG-11522).
    it('No excludes L2 voters with a merge-joined NOT EXISTS', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({ votedInElection: { eq: 'No' } }),
        ),
      ).toBe(
        'NOT EXISTS (SELECT /*+ MERGE(eav) */ 1 FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav WHERE eav.id = v.`id`)',
      )
    })

    it('No also excludes the campaign-recorded voters', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({
            votedInElection: { eq: 'No' },
            votedInElectionReportedIds: { in: [REPORTED] },
          }),
        ),
      ).toBe(
        "(NOT EXISTS (SELECT /*+ MERGE(eav) */ 1 FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav WHERE eav.id = v.`id`) AND v.`id` NOT IN ('" +
          REPORTED +
          "'))",
      )
    })

    // The table is nationwide and a district never crosses a state line, so
    // the read is cut to the district's state by the LALVOTERID prefix (L2's
    // id is `LAL` + the state code). Unscoped, every evaluate sort-merged all
    // 47M rows and nine turfs saved together outran the 10s wait (ENG-12000).
    it('scopes both directions to the state when one is given', () => {
      const yes = buildVoterFiltersSql(
        createBag(),
        parseFilters({ votedInElection: { eq: 'Yes' } }),
        undefined,
        undefined,
        undefined,
        false,
        'TX',
      )
      expect(yes).toBe(
        "v.`id` IN (SELECT /*+ MERGE(eav) */ eav.id FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav WHERE eav.LALVOTERID LIKE 'LALTX%')",
      )
      const no = buildVoterFiltersSql(
        createBag(),
        parseFilters({ votedInElection: { eq: 'No' } }),
        undefined,
        undefined,
        undefined,
        false,
        'TX',
      )
      expect(no).toBe(
        "NOT EXISTS (SELECT /*+ MERGE(eav) */ 1 FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav WHERE eav.id = v.`id` AND eav.LALVOTERID LIKE 'LALTX%')",
      )
    })

    it('leaves the read unscoped for a state that is not a two-letter code', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({ votedInElection: { eq: 'Yes' } }),
          undefined,
          undefined,
          undefined,
          false,
          "T'X",
        ),
      ).toBe(
        'v.`id` IN (SELECT /*+ MERGE(eav) */ eav.id FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav)',
      )
    })

    it('emits no clause when both values are selected', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({
            votedInElection: { in: ['Yes', 'No'] },
            votedInElectionReportedIds: { in: [REPORTED] },
          }),
        ),
      ).toBeNull()
    })

    it('ignores a reported id set without votedInElection', () => {
      expect(
        buildVoterFiltersSql(
          createBag(),
          parseFilters({ votedInElectionReportedIds: { in: [REPORTED] } }),
        ),
      ).toBeNull()
    })
  })

  it('builds the political-party Other predicate with an explicit null', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ politicalParty: { in: ['Other'] } }),
    )

    expect(sql).toContain('v.`Parties_Description` IS NULL OR')
    expect(sql).toContain('NOT IN (:p0')
    expect(bag.params.map(({ value }) => value)).toEqual([
      ...ALL_KNOWN_PARTY_VALUES,
    ])
  })

  it('includes nulls in a numeric range when asked', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ ageInt: { gte: 30, lte: 40, _includeNull: true } }),
    )

    expect(sql).toBe(
      '(v.`Age_Int` >= :p0 AND v.`Age_Int` <= :p1 OR v.`Age_Int` IS NULL)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: '30', type: 'INT' },
      { name: 'p1', value: '40', type: 'INT' },
    ])
  })

  it('renders hasAnyPhone as cell OR landline', () => {
    const bag = createBag()

    expect(buildVoterFiltersSql(bag, parseFilters({ hasAnyPhone: true }))).toBe(
      '(v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL OR ' +
        'v.`VoterTelephones_LandlineFormatted` IS NOT NULL)',
    )
    expect(bag.params).toEqual([])
  })

  // Id sets stay interpolated rather than bound: the contract permits 100k ids
  // per set, well past the API's 10,000-parameter ceiling.
  it('renders an id set as IN / NOT IN over the primary key', () => {
    const id = '11111111-1111-1111-1111-111111111111'
    const inBag = createBag()
    const notInBag = createBag()

    expect(
      buildVoterFiltersSql(inBag, parseFilters({ id: { in: [id] } })),
    ).toBe(`v.\`id\` IN ('${id}')`)
    expect(
      buildVoterFiltersSql(notInBag, parseFilters({ id: { notIn: [id] } })),
    ).toBe(`v.\`id\` NOT IN ('${id}')`)
    expect(inBag.params).toEqual([])
    expect(notInBag.params).toEqual([])
  })

  // `Language_Code` is nullable with no sentinel, so "speaks something else"
  // and "we were never told" are distinguishable — and 'Other' used to answer
  // for both, returning most of a district. Nothing covered the predicate's
  // NULL behaviour, which is how the `OR ... IS NULL` survived.
  describe('language', () => {
    const languageSql = (values: string[]) =>
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ language: { in: values } }),
      )

    it('keeps Other to languages we actually have', () => {
      const sql = languageSql(['Other'])
      expect(sql).toContain('IS NOT NULL')
      expect(sql).not.toContain('IS NULL)')
    })

    it('gives the never-recorded rows to Unknown', () => {
      const sql = languageSql(['Unknown'])
      expect(sql).toContain('IS NULL')
      expect(sql).not.toContain('IS NOT NULL')
    })

    // The two together are the OLD 'Other'. Saved lists are migrated to name
    // both precisely so their audience does not change under them.
    it('reproduces the old Other when both are selected', () => {
      const sql = languageSql(['Other', 'Unknown'])
      expect(sql).toContain('IS NOT NULL')
      expect(sql).toContain('IS NULL')
    })

    // The short-circuit counts values, so it had to learn there are four.
    // Left at three, this would drop the filter and return the district.
    it('only drops the filter when all four are selected', () => {
      expect(languageSql(['English', 'Spanish', 'Other'])).not.toBeNull()
      expect(languageSql(['English', 'Spanish', 'Other', 'Unknown'])).toBeNull()
    })
  })

  // The comparison here is on STRING, not uuid. Postgres casts to `::uuid[]`,
  // which normalizes case, so an uppercase id has to be lowercased or an
  // exclude set would match nothing and silently widen the audience.
  it('lowercases ids so a mixed-case uuid still matches', () => {
    const mixed = '11111111-1111-4111-A111-111111111111'

    expect(
      buildVoterFiltersSql(createBag(), parseFilters({ id: { in: [mixed] } })),
    ).toBe(`v.\`id\` IN ('${mixed.toLowerCase()}')`)
    expect(
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ id: { notIn: [mixed] } }),
      ),
    ).toBe(`v.\`id\` NOT IN ('${mixed.toLowerCase()}')`)
  })

  it('lowercases override id sets too', () => {
    const include = ['AAAAAAAA-1111-4111-8111-111111111111']
    const exclude = ['BBBBBBBB-2222-4222-8222-222222222222']
    const sql = buildVoterFiltersSql(createBag(), noFilters(), undefined, {
      include,
      exclude,
    })

    expect(sql).toContain(include[0]?.toLowerCase())
    expect(sql).toContain(exclude[0]?.toLowerCase())
    expect(sql).not.toContain('AAAAAAAA')
    expect(sql).not.toContain('BBBBBBBB')
  })

  // The uuid shape is what makes interpolating an id set safe, so it is
  // re-checked at the point of interpolation rather than trusted from the
  // schema: anything else is refused instead of reaching the statement.
  it('refuses to interpolate an id that is not a uuid', () => {
    expect(() =>
      buildVoterFiltersSql(createBag(), noFilters(), undefined, {
        include: ["' OR 1=1 --"],
      }),
    ).toThrow('Refusing to inline a non-uuid id')
    expect(() =>
      buildVoterFiltersSql(
        createBag(),
        parseFilters({ voterStatus: { in: ['Super'] } }),
        { exclude: ['not-a-uuid'] },
      ),
    ).toThrow('Refusing to inline a non-uuid id')
  })

  // Mirrors the Postgres path's `::integer[]` cast, which rounds. Without it a
  // fractional value the contract permits would match zero rows here and some
  // rows there.
  it('rounds a fractional value in a numeric in-list', () => {
    const bag = createBag()

    expect(
      buildVoterFiltersSql(bag, parseFilters({ ageInt: { in: [30.5] } })),
    ).toBe('v.`Age_Int` IN (:p0)')
    expect(bag.params).toEqual([{ name: 'p0', value: '31', type: 'INT' }])
  })

  it('matches a NULL Voter_Status when Unknown is the only voterStatus', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ voterStatus: { eq: 'Unknown' } }),
    )

    expect(sql).toBe('(v.`Voter_Status` = :p0 OR v.`Voter_Status` IS NULL)')
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Unknown', type: 'STRING' },
    ])
  })

  it('matches a NULL Voter_Status when Unknown is among other voterStatus values', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ voterStatus: { in: ['Super', 'Unknown'] } }),
    )

    expect(sql).toBe(
      '(v.`Voter_Status` IN (:p0, :p1) OR v.`Voter_Status` IS NULL)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Super', type: 'STRING' },
      { name: 'p1', value: 'Unknown', type: 'STRING' },
    ])
  })

  it('leaves NULL Voter_Status out when Unknown is not selected', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ voterStatus: { in: ['Super', 'Likely'] } }),
    )

    expect(sql).toBe('v.`Voter_Status` IN (:p0, :p1)')
    expect(sql).not.toContain('IS NULL')
  })

  it('matches a NULL Early_Vote_Status when Unknown is among the values', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ earlyVoteStatus: { in: ['Very Likely', 'Unknown'] } }),
    )

    expect(sql).toBe(
      '(v.`Early_Vote_Status` IN (:p0, :p1)' +
        ' OR v.`Early_Vote_Status` IS NULL)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Very likely', type: 'STRING' },
      { name: 'p1', value: 'Unknown', type: 'STRING' },
    ])
  })

  it('binds a Title Case early-vote value as the column spells it', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ earlyVoteStatus: { eq: 'Very Unlikely' } }),
    )

    expect(sql).toBe('v.`Early_Vote_Status` = :p0')
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Very unlikely', type: 'STRING' },
    ])
  })

  it('leaves NULL Early_Vote_Status out when Unknown is not selected', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ earlyVoteStatus: { eq: 'Likely' } }),
    )

    expect(sql).toBe('v.`Early_Vote_Status` = :p0')
  })

  it('scopes idOverrides to the voterStatus clause only', () => {
    const include = ['11111111-1111-1111-1111-111111111111']
    const exclude = ['22222222-2222-2222-2222-222222222222']
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ voterStatus: { in: ['Super'] }, hasCellPhone: true }),
      { include, exclude },
    )

    expect(sql).toContain(
      '((v.`Voter_Status` IN (:p0) AND v.`id` NOT IN ' +
        `('${exclude[0]}')) OR v.\`id\` IN ('${include[0]}'))`,
    )
    // The channel filter stays outside the override composite.
    expect(sql).toContain('v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL')
    expect(bag.params).toEqual([{ name: 'p0', value: 'Super', type: 'STRING' }])
  })

  it('composes contactsMadeIdOverrides as its own top-level clause', () => {
    const include = ['11111111-1111-1111-1111-111111111111']
    const bag = createBag()
    const sql = buildVoterFiltersSql(bag, noFilters(), undefined, { include })

    expect(sql).toBe(`(TRUE OR v.\`id\` IN ('${include[0]}'))`)
    expect(bag.params).toEqual([])
  })

  it('returns null when nothing is filtered', () => {
    const bag = createBag()

    expect(buildVoterFiltersSql(bag, noFilters())).toBeNull()
    expect(bag.params).toEqual([])
  })
})

describe('aggregate and page queries', () => {
  it('selects count and both averages', () => {
    const { sql } = buildAggregatesSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql).toContain('COUNT(*) AS count')
    expect(sql).toContain('AVG(v.`Age_Int`) AS avgAge')
    expect(sql).toContain('AVG(v.`Estimated_Income_Amount_Int`) AS avgIncome')
  })

  // The whole list-detail payload from one scan. Each channel's COUNT_IF has
  // to compile to the same predicate the equivalent filter key does, or a
  // reachability tile stops describing the list a user can actually build.
  it('emits demographics plus one conditional count per channel', () => {
    const { sql, params } = buildListDetailAggregatesSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql).toBe(
      'SELECT COUNT(*) AS count,' +
        ' AVG(v.`Age_Int`) AS avgAge,' +
        ' AVG(v.`Estimated_Income_Amount_Int`) AS avgIncome,' +
        ' COUNT_IF(v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL)' +
        ' AS sms,' +
        ' COUNT_IF(v.`VoterTelephones_LandlineFormatted` IS NOT NULL)' +
        ' AS robocall,' +
        ' COUNT_IF((v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL' +
        ' OR v.`VoterTelephones_LandlineFormatted` IS NOT NULL))' +
        ' AS phoneBanking,' +
        ' COUNT_IF((v.`Residence_Addresses_AddressLine` IS NOT NULL' +
        " AND v.`Residence_Addresses_AddressLine` != ''))" +
        ' AS doorKnocking,' +
        ' COUNT_IF(FALSE) AS email' +
        ` FROM ${VOTERS_TABLE} v` +
        ' WHERE v.`State` = :p0 AND v.`US_Congressional_District` = :p1',
    )
    expect(params).toEqual([
      { name: 'p0', value: 'CA', type: 'STRING' },
      { name: 'p1', value: '29', type: 'STRING' },
    ])
  })

  // The five statements this replaced each AND'd one channel's filter key
  // into the scope. Pin each COUNT_IF to what that key still compiles to, so
  // a change to the filter vocabulary cannot silently leave a tile behind.
  it('counts each channel on the same predicate its filter key builds', () => {
    const { sql } = buildListDetailAggregatesSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    const channelByFilterKey: Record<string, string> = {
      hasCellPhone: 'sms',
      hasLandline: 'robocall',
      hasAnyPhone: 'phoneBanking',
      hasAddress: 'doorKnocking',
    }
    for (const [key, channel] of Object.entries(channelByFilterKey)) {
      const predicate = buildVoterFiltersSql(
        createBag(),
        parseFilters({ [key]: true }),
      )
      expect(sql).toContain(`COUNT_IF(${predicate}) AS ${channel}`)
    }
  })

  it('does not de-duplicate by household — the aggregates path never has', () => {
    const { sql } = buildListDetailAggregatesSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql).not.toContain('DISTINCT')
  })

  it('orders a page by id and applies LIMIT/OFFSET', () => {
    const { sql, params } = buildPageSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id', 'FirstName'],
      take: 50,
      skip: 100,
    })

    expect(sql).toContain('SELECT v.`id` AS `id`, v.`FirstName` AS `FirstName`')
    expect(sql.endsWith('ORDER BY v.`id` LIMIT :p2 OFFSET :p3')).toBe(true)
    expect(params).toEqual([
      { name: 'p0', value: 'CA', type: 'STRING' },
      { name: 'p1', value: '29', type: 'STRING' },
      { name: 'p2', value: '50', type: 'INT' },
      { name: 'p3', value: '100', type: 'INT' },
    ])
  })

  it('pages by keyset after an id, with no OFFSET', () => {
    const { sql, params } = buildPageSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      take: 10_000,
      skip: 0,
      afterId: 'p0009999',
    })

    expect(sql).toContain(
      'WHERE v.`State` = :p0 AND v.`US_Congressional_District` = :p1' +
        ' AND v.`id` > :p2 ORDER BY v.`id` LIMIT :p3',
    )
    expect(sql).not.toContain('OFFSET')
    expect(params).toContainEqual({
      name: 'p2',
      value: 'p0009999',
      type: 'STRING',
    })
  })

  it('cuts the sample to a hash slice and binds size, seed and divisor', () => {
    const { sql, params } = buildSampleSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      size: 500,
      seed: 7,
      hashDivisor: 400,
      hasCellPhone: true,
    })

    expect(sql).toContain(
      'AND v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL',
    )
    expect(sql).toContain('AND pmod(xxhash64(v.`id`, :p2), :p3) = 0')
    // Only the slice is sorted, by the same seeded hash that cut it, so the
    // LIMIT takes a uniform draw rather than the first rows Spark scans.
    expect(sql).toContain('ORDER BY xxhash64(v.`id`, :p2), v.`id` LIMIT :p4')
    expect(sql.endsWith('LIMIT :p4')).toBe(true)
    expect(params).toEqual([
      { name: 'p0', value: 'CA', type: 'STRING' },
      { name: 'p1', value: '29', type: 'STRING' },
      { name: 'p2', value: '7', type: 'INT' },
      { name: 'p3', value: '400', type: 'INT' },
      { name: 'p4', value: '500', type: 'INT' },
    ])
  })

  it('orders the whole pool by the seeded hash when the divisor is 1', () => {
    const { sql, params } = buildSampleSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      size: 500,
      seed: 7,
      hashDivisor: 1,
    })

    expect(sql).not.toContain('pmod')
    expect(sql).toContain('ORDER BY xxhash64(v.`id`, :p2), v.`id` LIMIT :p3')
    expect(params).toEqual(
      expect.arrayContaining([
        { name: 'p2', value: '7', type: 'INT' },
        { name: 'p3', value: '500', type: 'INT' },
      ]),
    )
  })

  it('draws within an audience: its filters, its frozen ids, the same slice', () => {
    const member = '0ac8551e-b5ab-2ef0-a941-94e8b43b1e1e'
    const { sql, params } = buildSampleSql({
      district: CONGRESSIONAL,
      filters: parseFilters({
        hasCellPhone: true,
        homeowner: { in: ['No'] },
        id: { in: [member] },
      }),
      columns: ['id'],
      size: 4000,
      seed: 7,
      hashDivisor: 4,
    })

    const where = sql.slice(sql.indexOf('WHERE'), sql.indexOf('pmod'))
    expect(where).toContain(
      'v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL',
    )
    expect(where).toContain('v.`Homeowner_Probability_Model`')
    expect(where).toContain(member)
    // The audience narrows the population; the seeded slice still cuts it,
    // so the same seed over the same audience takes the same people.
    expect(sql).toMatch(/AND pmod\(xxhash64\(v\.`id`, :p\d+\), :p\d+\) = 0/)
    expect(params).toEqual(
      expect.arrayContaining([
        { name: expect.any(String), value: '7', type: 'INT' },
        { name: expect.any(String), value: '4', type: 'INT' },
        { name: expect.any(String), value: '4000', type: 'INT' },
      ]),
    )
    expect(sql).toMatch(/ORDER BY xxhash64\(v\.`id`, :p\d+\), v\.`id`/)
  })

  it('orders a weighted draw by -ln(u) / w, u the same seeded hash', () => {
    const { sql, params } = buildSampleSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      size: 500,
      seed: 7,
      hashDivisor: 400,
      weight: (bag) => `CAST(${bag.bind('2')} AS DOUBLE)`,
    })

    // Still cut to the slice first; only the order within it changes.
    expect(sql).toContain('AND pmod(xxhash64(v.`id`, :p2), :p3) = 0')
    expect(sql).toContain(
      'ORDER BY -ln((pmod(xxhash64(v.`id`, :p2), 4294967296) + 0.5)' +
        ' / 4294967296) / (CAST(:p4 AS DOUBLE)), v.`id` LIMIT :p5',
    )
    expect(params.slice(4)).toEqual([
      { name: 'p4', value: '2', type: 'STRING' },
      { name: 'p5', value: '500', type: 'INT' },
    ])
  })

  it('excludes the requested ids and negates hasCellPhone', () => {
    const id = '0ac8551e-b5ab-2ef0-a941-94e8b43b1e1e'
    const { sql } = buildSampleSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      size: 10,
      seed: 1,
      hashDivisor: 1,
      hasCellPhone: false,
      excludeIds: [id],
    })

    expect(sql).toContain('AND v.`VoterTelephones_CellPhoneFormatted` IS NULL')
    expect(sql).toContain(`AND v.\`id\` NOT IN ('${id}')`)
  })

  it('refuses to inline a non-uuid exclude id', () => {
    expect(() =>
      buildSampleSql({
        district: CONGRESSIONAL,
        filters: noFilters(),
        columns: ['id'],
        size: 10,
        seed: 1,
        hashDivisor: 1,
        excludeIds: ["' OR 1=1 --"],
      }),
    ).toThrow(/non-uuid/)
  })

  it('ORs the saved sets into the overlap count', () => {
    const { sql, params } = buildOverlapCountSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      savedFilterSets: [parseFilters({ hasCellPhone: true }), parseFilters({})],
    })

    expect(sql).toContain(
      'AND (v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL OR TRUE)',
    )
    expect(params.map(({ value }) => value)).toEqual(['CA', '29'])
  })

  it('matches nothing when there are no saved sets', () => {
    const { sql } = buildOverlapCountSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      savedFilterSets: [],
    })

    expect(sql).toContain('AND FALSE')
  })
})

describe('buildCsvSql', () => {
  it('null-coalesces every column so NULL is a blank field, not "null"', () => {
    const { sql, params } = buildCsvSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
    })

    expect(sql).toContain(
      "nvl(CAST(v.`LALVOTERID` AS STRING), '') AS `Voter ID`",
    )
    expect(sql).toContain(
      "nvl(CAST(v.`FirstName` AS STRING), '') AS `First Name`",
    )
    expect(params.map(({ value }) => value)).toEqual(['CA', '29'])
  })

  it('omits excluded columns from the projection', () => {
    const { sql } = buildCsvSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      excludeColumns: ['Parties_Description'],
    })

    expect(sql).not.toContain('`Registered Party`')
    expect(sql).toContain('`First Name`')
  })

  // The exclusion is the only thing keeping the L2 id out of a Serve CSV, and
  // the header is a prefix of `State Voter ID` — so assert the delimited form,
  // or a projection still carrying the id would read as absent.
  it('omits the L2 voter id column when excluded', () => {
    const { sql } = buildCsvSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      excludeColumns: ['LALVOTERID'],
    })

    expect(sql).not.toContain('`Voter ID`')
    expect(sql).toContain('`State Voter ID`')
  })
})

describe('distinct landline count', () => {
  const scope = { district: CONGRESSIONAL, filters: noFilters() }

  it('counts distinct dialable landline numbers', () => {
    const plain = buildCountSql(scope)
    const distinct = buildCountSql({ ...scope, distinctLandline: true })

    expect(plain.sql).toContain('COUNT(*)')
    expect(distinct.sql).toContain('COUNT(DISTINCT CASE WHEN length(')
    expect(distinct.sql).toContain('`VoterTelephones_LandlineFormatted`')
    expect(distinct.sql).toContain('regexp_replace(')
    expect(distinct.sql).toContain("'[^0-9]'")
    // 10 digits, dropping a leading US 1 — the phonebook's normalization.
    expect(distinct.sql).toContain('= 11 AND left(')
    expect(distinct.sql).toContain('ELSE NULL END')
  })
})

describe('distinct geo-targetable cell phone count', () => {
  const scope = { district: CONGRESSIONAL, filters: noFilters() }

  it('counts distinct cells of people with a state, city and zip', () => {
    const { sql } = buildCountSql({
      ...scope,
      distinctGeoTargetableCellPhone: true,
    })

    expect(sql).toContain('COUNT(DISTINCT CASE WHEN nullif(')
    for (const column of [
      'Residence_Addresses_State',
      'Residence_Addresses_City',
      'Residence_Addresses_Zip',
    ]) {
      expect(sql).toContain(`nullif(v.\`${column}\`, '') IS NOT NULL`)
    }
    expect(sql).toContain(
      "THEN nullif(v.`VoterTelephones_CellPhoneFormatted`, '') END",
    )
  })

  it('leaves out opted-out numbers by their last ten digits', () => {
    const { sql } = buildCountSql({
      ...scope,
      distinctGeoTargetableCellPhone: true,
      excludeCellPhoneKeys: ['5550002222', '5550003333'],
    })

    expect(sql).toContain(
      'AND right(regexp_replace(v.`VoterTelephones_CellPhoneFormatted`, ' +
        "'[^0-9]', ''), 10) NOT IN ('5550002222', '5550003333')",
    )
  })

  it('refuses to inline anything but a ten-digit number', () => {
    expect(() =>
      buildCountSql({
        ...scope,
        distinctGeoTargetableCellPhone: true,
        excludeCellPhoneKeys: ["555' OR 1=1 --"],
      }),
    ).toThrow('Refusing to inline a non-phone key')
  })
})

describe('household grouping', () => {
  const scope = { district: CONGRESSIONAL, filters: noFilters() }

  it('counts households rather than voters when grouping', () => {
    const plain = buildCountSql(scope)
    const grouped = buildCountSql({ ...scope, groupByHousehold: true })

    expect(plain.sql).toContain('COUNT(*)')
    expect(grouped.sql).toContain('COUNT(DISTINCT concat_ws')
    // Every component normalized, or one household splits into several rows.
    for (const column of HOUSEHOLD_KEY_RESIDENCE_COLUMNS) {
      expect(grouped.sql).toContain(`upper(trim(coalesce(v.\`${column}\``)
    }
  })

  it('keeps one representative row per household, sized by matching voters', () => {
    const { sql } = buildPageSql({
      ...scope,
      columns: ['id'],
      take: 20,
      skip: 0,
      groupByHousehold: true,
    })

    // Spark has no DISTINCT ON; the dedupe is ROW_NUMBER filtered to 1.
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY')
    expect(sql).toContain('WHERE rn = 1')
    expect(sql).not.toContain('DISTINCT ON')
    expect(sql).toContain('COUNT(*) OVER (PARTITION BY')
    expect(sql).toContain('AS `householdId`')
    expect(sql).toContain('AS `householdSize`')
    // rn is scaffolding for the dedupe, not part of the row contract.
    expect(sql).toContain('EXCEPT (rn)')
  })

  it('leaves the ungrouped page query undeduped', () => {
    const { sql } = buildPageSql({
      ...scope,
      columns: ['id'],
      take: 20,
      skip: 0,
    })

    expect(sql).not.toContain('ROW_NUMBER')
    expect(sql).not.toContain('householdId')
  })
})

describe('buildPersonSql', () => {
  const scope = { district: CONGRESSIONAL, filters: noFilters() }
  const ID = '001252fe-fada-36f5-8fac-1044a4341bd5'

  it('keeps the district scope on a single-voter read', () => {
    const { sql, params } = buildPersonSql({
      ...scope,
      columns: ['id'],
      id: ID,
    })

    // Without the scope an id from another office would resolve through this
    // district's drawer.
    expect(sql).toContain('v.`State` = :p0')
    expect(sql).toContain('v.`US_Congressional_District` = :p1')
    expect(sql).toContain('v.`id` = :p2')
    expect(sql).toContain('LIMIT 1')
    expect(params.map(({ value }) => value)).toEqual(['CA', '29', ID])
  })

  it('trails the named columns with the L2 early/absentee flag', () => {
    const { sql } = buildPersonSql({ ...scope, columns: ['id'], id: ID })

    expect(sql).toContain(
      "SELECT v.`id` AS `id`, (v.`id` IN (SELECT /*+ MERGE(eav) */ eav.id FROM goodparty_data_catalog.mart_gp_api.gp_api_voter_eav_general_2026 eav WHERE eav.LALVOTERID LIKE 'LALCA%')) AS `early_absentee_voted` FROM",
    )
  })

  // Postgres cast to `uuid` and folded case; this column is a STRING that does
  // not, and z.guid() hands the id through in whatever case it arrived.
  it('folds a mixed-case guid to match the stored value', () => {
    const { params } = buildPersonSql({
      ...scope,
      columns: ['id'],
      id: ID.toUpperCase(),
    })

    expect(params.at(-1)?.value).toBe(ID)
  })

  it('binds the id rather than splicing it', () => {
    const { sql } = buildPersonSql({
      ...scope,
      columns: ['id'],
      id: "' OR 1=1 --",
    })

    expect(sql).not.toContain('OR 1=1')
  })
})

describe('precinct filter', () => {
  const paramValues = (bag: ReturnType<typeof createBag>) =>
    bag.params.map((p) => p.value)

  it('matches on the (county, precinct) tuple, not the precinct alone', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ precinct: { in: ['ORANGE|711'] } }),
    )
    expect(sql).toContain('(v.`County`, v.`Precinct`) IN ((:p0, :p1))')
    expect(paramValues(bag)).toEqual(['ORANGE', '711'])
  })

  it('binds every pair rather than splicing values into the statement', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ precinct: { in: ["ORANGE|O'BRIEN 1", 'DADE|2'] } }),
    )
    expect(sql).not.toContain("O'BRIEN")
    expect(paramValues(bag)).toEqual(['ORANGE', "O'BRIEN 1", 'DADE', '2'])
  })

  // The Unknown pill. A tuple comparison against '' matches nothing, so
  // without this branch selecting Unknown would silently return zero voters
  // for a bucket that can hold millions (every NH voter is in one).
  it('resolves an empty precinct to IS NULL, scoped to its county', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({ precinct: { in: ['HILLSBOROUGH|'] } }),
    )
    expect(sql).toBe('(v.`County` = :p0 AND v.`Precinct` IS NULL)')
    expect(paramValues(bag)).toEqual(['HILLSBOROUGH'])
  })

  it('ORs the unknown bucket together with named precincts', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({
        precinct: { in: ['LOS ANGELES|CARSON-0028', 'LOS ANGELES|'] },
      }),
    )
    expect(sql).toContain(' OR ')
    expect(sql).toContain('IS NULL')
    expect(sql).toContain('(v.`County`, v.`Precinct`) IN ((:p0, :p1))')
  })

  it('keeps a precinct containing the delimiter intact', () => {
    const bag = createBag()
    buildVoterFiltersSql(bag, parseFilters({ precinct: { in: ['DADE|A|B'] } }))
    expect(paramValues(bag)).toEqual(['DADE', 'A|B'])
  })

  it('ANDs with other filters instead of replacing them', () => {
    const bag = createBag()
    const sql = buildVoterFiltersSql(
      bag,
      parseFilters({
        precinct: { in: ['ORANGE|711'] },
        hasCellPhone: true,
      }),
    )
    expect(sql).toContain(' AND ')
    expect(sql).toContain('VoterTelephones_CellPhoneFormatted')
  })
})

describe('buildPrecinctsSql', () => {
  it('groups the district by county and precinct with a voter count', () => {
    const { sql } = buildPrecinctsSql({ district: CONGRESSIONAL })
    expect(sql).toContain('COUNT(*) AS voters')
    expect(sql).toContain('GROUP BY v.`County`, v.`Precinct`')
    expect(sql).toContain(`FROM ${VOTERS_TABLE} v`)
  })

  it('scopes to the district the same way every other read does', () => {
    const { sql, params } = buildPrecinctsSql({ district: CONGRESSIONAL })
    expect(sql).toContain('v.`US_Congressional_District` = :p1')
    expect(params.map((p) => p.value)).toContain('29')
    expect(params.map((p) => p.value)).toContain('CA')
  })

  // The option list is the dimension's vocabulary. If it narrowed with the
  // other filters, a precinct the user had already picked could vanish from
  // the list while staying in the saved filter.
  it('applies no filters', () => {
    const { sql } = buildPrecinctsSql({ district: CONGRESSIONAL })
    expect(sql).not.toContain('Voter_Status')
    expect(sql).not.toContain('Parties_Description')
  })

  it('asks for one row beyond the cap so truncation is detectable', () => {
    const { params } = buildPrecinctsSql({ district: CONGRESSIONAL })
    expect(params.map((p) => p.value)).toContain(
      String(MAX_PRECINCT_OPTIONS + 1),
    )
  })

  it('orders by voter count so a truncated list keeps the largest', () => {
    const { sql } = buildPrecinctsSql({ district: CONGRESSIONAL })
    expect(sql).toContain('ORDER BY voters DESC')
  })

  it('drops the district predicate on the voter-only path', () => {
    const { sql } = buildPrecinctsSql({ district: STATEWIDE })
    expect(sql).toContain('v.`State` = :p0')
    expect(sql).not.toContain('v.`State` = :p0 AND v.`State`')
  })
})

describe('people table selection', () => {
  it('maps each dataset to its mart table', () => {
    expect(peopleTable({ base: 'voters' })).toBe(VOTERS_TABLE)
    expect(peopleTable({ base: 'constituents' })).toBe(CONSTITUENTS_TABLE)
  })

  const statementsFor = (district: DbxDistrict) => {
    const scope = { district, filters: noFilters() }
    return [
      buildCountSql(scope),
      buildAggregatesSql(scope),
      buildListDetailAggregatesSql(scope),
      buildPageSql({ ...scope, columns: ['id'], take: 1, skip: 0 }),
      buildPageSql({
        ...scope,
        columns: ['id'],
        take: 1,
        skip: 0,
        groupByHousehold: true,
      }),
      buildOverlapCountSql({ ...scope, savedFilterSets: [] }),
      buildPersonSql({
        ...scope,
        columns: ['id'],
        id: '11111111-1111-1111-1111-111111111111',
      }),
      buildPrecinctsSql({ district }),
      buildSampleSql({
        ...scope,
        columns: ['id'],
        size: 10,
        seed: 1,
        hashDivisor: 2,
      }),
      buildCsvSql(scope),
      buildDoorKnockingEvaluateSql({
        ...scope,
        bbox: { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 },
        maxPeople: 10,
      }),
      buildDoorKnockingResidentsSql({
        district,
        addressKeys: ['1 MAIN ST||12345'],
        residentsCap: 10,
      }),
      buildPackSql({ district }),
      buildDistrictStatsSql(district),
      buildRankPrecinctsSql(scope),
    ]
  }

  it.each([
    ['voters', VOTERS_TABLE, CONSTITUENTS_TABLE],
    ['constituents', CONSTITUENTS_TABLE, VOTERS_TABLE],
  ] as const)(
    'every builder reads the %s table and never the other',
    (dataset, table, otherTable) => {
      const district: DbxDistrict = {
        ...CONGRESSIONAL,
        dataset: { base: dataset },
        table: peopleTable({ base: dataset }),
      }
      for (const { sql } of statementsFor(district)) {
        expect(sql).toContain(`FROM ${table} v`)
        expect(sql).not.toContain(otherTable)
      }
    },
  )
})

describe('contactOverlayTable', () => {
  const ID = '001252fe-fada-36f5-8fac-1044a4341bd5'
  const ORG = 'eo-123'
  const FED = 'gp_api_pg_dev.public'
  const MATCH = `${FED}.contact_upload_match`
  const UPLOAD = `${FED}.contact_upload`
  const PANEL = `${FED}.managed_civic_panel`
  const SEAT = `${FED}.civic_panel_membership`
  const USER = `${FED}.user`
  const PROFILE = `${FED}.resident_profile`
  // The import overlay as the dataset carries it: uploads reachable. The
  // resident layer is a separate flag and the describes below vary it.
  const overlaid = (
    district: DbxDistrict,
    overlayDistrictId: string,
  ): DbxDistrict => {
    const dataset = {
      base: district.dataset.base,
      overlayOrgSlug: ORG,
      overlayDistrictId,
      overlayUploads: true as const,
    }
    const identity = { ...district, dataset }
    return { ...identity, table: contactOverlayTable(identity) }
  }
  const layered = (
    flags: { overlayUploads?: true; residentLayer?: true },
    target: DbxDistrict = CONGRESSIONAL,
    overlayDistrictId = target.districtId,
  ): DbxDistrict => {
    const dataset = {
      base: target.dataset.base,
      overlayOrgSlug: ORG,
      overlayDistrictId,
      ...flags,
    }
    const identity = { ...target, dataset }
    return { ...identity, table: contactOverlayTable(identity) }
  }
  const both = { overlayUploads: true, residentLayer: true } as const
  const residentsOnly = { residentLayer: true } as const

  it('reads the plain table when the dataset has no overlay', () => {
    expect(contactOverlayTable(CONGRESSIONAL)).toBe(VOTERS_TABLE)
  })

  it('joins the org upload fold directly over the federated tables', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)

    // The same fold the dbt view ran, inlined: one row per person, is_new
    // ANDed, latest non-null value by upload time then row.
    expect(district.table).toContain(
      `(SELECT up.id AS id, coalesce(up.is_new, false) AS is_new,` +
        ` false AS is_resident,` +
        ` up.first_name AS upload_first_name,` +
        ` up.last_name AS upload_last_name,` +
        ` up.email AS upload_email,` +
        ` up.cell_phone AS upload_cell_phone,` +
        ` up.landline AS upload_landline,` +
        ` up.address_line AS upload_address_line,` +
        ` up.city AS upload_city,` +
        ` up.zip AS upload_zip` +
        ` FROM (SELECT matches.person_id AS id,` +
        ` bool_and(matches.is_new_person) AS is_new,`,
    )
    expect(district.table).toContain(
      ` FROM ${MATCH} matches` +
        ` INNER JOIN ${UPLOAD} uploads` +
        ` ON matches.upload_id = uploads.id` +
        ` AND matches.organization_slug = uploads.organization_slug` +
        ` WHERE matches.person_id IS NOT NULL` +
        ` AND matches.organization_slug = '${ORG}'` +
        ` AND uploads.organization_slug = '${ORG}'` +
        ` GROUP BY matches.person_id) up`,
    )
    expect(district.table).not.toContain('contact_overlay')
    expect(district.table).not.toContain(`INNER JOIN ${FED}.user`)
  })

  it('keeps upload precedence over L2 and L2 names for a matched person', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)

    expect(district.table).toContain(
      ' coalesce(b.`FirstName`, o.`upload_first_name`) AS `FirstName`,' +
        ' coalesce(b.`LastName`, o.`upload_last_name`) AS `LastName`,' +
        ' coalesce(o.`upload_cell_phone`,' +
        ' b.`VoterTelephones_CellPhoneFormatted`)' +
        ' AS `VoterTelephones_CellPhoneFormatted`,' +
        ' coalesce(o.`upload_landline`,' +
        ' b.`VoterTelephones_LandlineFormatted`)' +
        ' AS `VoterTelephones_LandlineFormatted`,' +
        ' coalesce(o.`upload_address_line`,' +
        ' b.`Residence_Addresses_AddressLine`)' +
        ' AS `Residence_Addresses_AddressLine`,' +
        ' coalesce(o.`upload_city`, b.`Residence_Addresses_City`)' +
        ' AS `Residence_Addresses_City`,' +
        ' coalesce(o.`upload_zip`, b.`Residence_Addresses_Zip`)' +
        ' AS `Residence_Addresses_Zip`,',
    )
    expect(district.table).toContain(
      " coalesce(b.`Residence_Addresses_State`, 'CA')" +
        ' AS `Residence_Addresses_State`,' +
        ' o.`upload_email` AS `Email`,' +
        ' (b.`id` IS NULL AND coalesce(o.`is_new`, false))' +
        ' AS `ContactIsNew`,' +
        " CASE WHEN b.`id` IS NOT NULL THEN 'l2'" +
        " WHEN coalesce(o.`is_new`, false) THEN 'imported'" +
        " ELSE 'l2' END AS `ContactSource`",
    )
  })

  it('drops new people in another district and keeps L2 scope columns', () => {
    const district = overlaid(
      CONGRESSIONAL,
      'ffffffff-0000-0000-0000-000000000000',
    )

    // Any other district drops the import-only rows, so an imported person
    // with no L2 row there falls out of the scope filter.
    expect(district.table).toContain('(SELECT * FROM (SELECT up.id AS id,')
    expect(district.table).toContain(') m WHERE NOT m.is_new) o')
    expect(district.table).not.toContain("'CA' AS `State`")
  })

  it('writes only State onto a statewide district', () => {
    const district = overlaid(STATEWIDE, STATEWIDE.districtId)

    expect(district.table).toContain('(SELECT b.* EXCEPT (`State`, `id`,')
    expect(district.table).toContain(", 'CA' AS `State`, coalesce(b.`id`")
    expect(district.table).toContain(
      ` FROM (SELECT * FROM ${VOTERS_TABLE} WHERE \`State\` = 'CA') b`,
    )
    expect(district.table).not.toContain('WHERE NOT m.is_new')
  })

  it('escapes a quote in the district name', () => {
    const district = overlaid(
      { ...CONGRESSIONAL, districtType: 'City', districtName: "O'FALLON" },
      CONGRESSIONAL.districtId,
    )

    expect(district.table).toContain("'O\\'FALLON' AS `City`")
    expect(district.table).toContain("`City` = 'O\\'FALLON'")
  })

  it('every builder reads the joined table', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const scope = { district, filters: noFilters() }

    for (const { sql } of [
      buildCountSql(scope),
      buildPageSql({ ...scope, columns: ['id'], take: 1, skip: 0 }),
      buildCsvSql(scope),
    ]) {
      expect(sql).toContain(`FROM ${district.table} v`)
    }
  })

  it('projects ContactSource without naming a resident table', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)

    expect(district.table).toContain('AS `ContactSource`')
    expect(district.table).not.toContain(USER)
  })

  it('leaves the plain read projecting l2 with no column named', () => {
    const { sql } = buildPersonSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id', 'ContactSource'],
      id: ID,
    })

    expect(sql).toContain("'l2' AS `ContactSource`")
  })

  describe('with the resident layer', () => {
    it('reads residents through the panel, the view and their profile', () => {
      const { table } = layered(residentsOnly)

      expect(table).toContain(
        ` FROM ${SEAT} m` +
          ` INNER JOIN ${PANEL} p` +
          ` ON p.id = m.civic_panel_id` +
          ` AND p.organization_slug = '${ORG}'` +
          ` INNER JOIN ${USER} u` +
          ` ON u.id = m.user_id` +
          ` LEFT JOIN ${PROFILE} rp` +
          ` ON rp.user_id = m.user_id` +
          ` WHERE u.resident_person_id IS NOT NULL` +
          ` AND m.consent_accepted_at IS NOT NULL`,
      )
      // The address appends addressLine2 only when it is non-empty.
      expect(table).toContain(
        ` nullif(trim(concat_ws(' ', rp.address_line1,` +
          ` nullif(trim(rp.address_line2), ''))), '') AS address_line,`,
      )
    })

    it('requires this office’s own consent on the seat, not just a global id', () => {
      const { table } = layered(residentsOnly)

      // resident_person_id is set once per user while consent is per panel, so
      // a seat on this office without its own consent is not a resident row.
      expect(table).toContain(' AND m.consent_accepted_at IS NOT NULL')
    })

    it('formats the resident phone from E.164 into the L2 cell shape', () => {
      const { table } = layered(residentsOnly)

      expect(table).toContain(
        " CASE WHEN (length(regexp_replace(u.phone, '[^0-9]', '')) = 10" +
          " OR (length(regexp_replace(u.phone, '[^0-9]', '')) = 11" +
          " AND left(regexp_replace(u.phone, '[^0-9]', ''), 1) = '1'))" +
          " AND right(regexp_replace(u.phone, '[^0-9]', ''), 10)" +
          " RLIKE '^[2-9][0-9]{2}[2-9][0-9]{6}$'" +
          " THEN concat('(', substring(right(regexp_replace(u.phone," +
          " '[^0-9]', ''), 10), 1, 3), ') '," +
          ' substring(right(regexp_replace(u.phone,' +
          " '[^0-9]', ''), 10), 4, 3), '-'," +
          ' substring(right(regexp_replace(u.phone,' +
          " '[^0-9]', ''), 10), 7, 4)) ELSE NULL END AS cell_phone,",
      )
    })

    it('puts a resident first for every column, then upload, then L2', () => {
      const { table } = layered(both)

      expect(table).toContain(
        ' coalesce(o.`resident_first_name`, b.`FirstName`,' +
          ' o.`upload_first_name`) AS `FirstName`,' +
          ' coalesce(o.`resident_last_name`, b.`LastName`,' +
          ' o.`upload_last_name`) AS `LastName`,' +
          ' coalesce(o.`resident_cell_phone`, o.`upload_cell_phone`,' +
          ' b.`VoterTelephones_CellPhoneFormatted`)' +
          ' AS `VoterTelephones_CellPhoneFormatted`,' +
          // A resident has no landline: it stays an upload's or L2's.
          ' coalesce(o.`upload_landline`,' +
          ' b.`VoterTelephones_LandlineFormatted`)' +
          ' AS `VoterTelephones_LandlineFormatted`,' +
          ' coalesce(o.`resident_address_line`, o.`upload_address_line`,' +
          ' b.`Residence_Addresses_AddressLine`)' +
          ' AS `Residence_Addresses_AddressLine`,' +
          ' coalesce(o.`resident_city`, o.`upload_city`,' +
          ' b.`Residence_Addresses_City`) AS `Residence_Addresses_City`,' +
          ' coalesce(o.`resident_zip`, o.`upload_zip`,' +
          ' b.`Residence_Addresses_Zip`) AS `Residence_Addresses_Zip`,',
      )
      expect(table).toContain(
        ' coalesce(o.`resident_email`, o.`upload_email`) AS `Email`,' +
          ' (b.`id` IS NULL AND (o.`is_resident`' +
          ' OR coalesce(o.`is_new`, false))) AS `ContactIsNew`,' +
          ` CASE WHEN b.\`id\` IS NOT NULL THEN 'l2'` +
          ` WHEN o.\`is_resident\` THEN 'residentSignup'` +
          ` WHEN coalesce(o.\`is_new\`, false) THEN 'imported'` +
          ` ELSE 'l2' END AS \`ContactSource\``,
      )
      // One row per id across the two layers: the branches are merged on it.
      expect(table).toContain(
        ' CASE WHEN r.id IS NOT NULL THEN false' +
          ' ELSE coalesce(up.is_new, false) END AS is_new,' +
          ' (r.id IS NOT NULL) AS is_resident,',
      )
      expect(table).toContain(
        ` FROM (SELECT matches.person_id AS id,` +
          ` bool_and(matches.is_new_person) AS is_new,`,
      )
      expect(table).toContain(
        ') up FULL OUTER JOIN (SELECT u.resident_person_id',
      )
      expect(table).toContain(') r ON r.id = up.id')
    })

    it('reads a resident the voter file holds as l2, never a new contact', () => {
      const { table } = layered(both)

      // A base row makes the source l2 whatever the overlay holds, and
      // ContactIsNew is only set where no base row exists.
      expect(table).toContain(
        ` CASE WHEN b.\`id\` IS NOT NULL THEN 'l2' WHEN o.\`is_resident\`` +
          ` THEN 'residentSignup'`,
      )
      expect(table).toContain(
        '(b.`id` IS NULL AND (o.`is_resident`' +
          ' OR coalesce(o.`is_new`, false))) AS `ContactIsNew`,',
      )
    })

    it('reads a resident the voter file does not hold as residentSignup', () => {
      const { table } = layered(residentsOnly)

      expect(table).toContain(
        ` CASE WHEN b.\`id\` IS NOT NULL THEN 'l2'` +
          ` WHEN o.\`is_resident\` THEN 'residentSignup'` +
          ` ELSE 'l2' END AS \`ContactSource\``,
      )
      expect(table).toContain(
        '(b.`id` IS NULL AND o.`is_resident`) AS `ContactIsNew`,',
      )
    })

    // The ENG-11574-adjacent trap this layer opened: the resident join and the
    // import join are gated by different flags, so an office whose only reason
    // to join is its residents must not read an upload's values or a person
    // only an import added. Two flags, not one "overlay" boolean.
    it('never reaches an upload when only the resident layer is on', () => {
      const { table } = layered(residentsOnly)

      expect(table).not.toContain(`${MATCH} matches`)
      expect(table).not.toContain(`${UPLOAD} uploads`)
      expect(table).not.toContain('upload_')
      // Resident values still beat L2's; only an upload is unreachable, and a
      // landline is therefore L2's alone.
      expect(table).toContain(
        'coalesce(o.`resident_cell_phone`, ' +
          'b.`VoterTelephones_CellPhoneFormatted`)' +
          ' AS `VoterTelephones_CellPhoneFormatted`, ' +
          'b.`VoterTelephones_LandlineFormatted`' +
          ' AS `VoterTelephones_LandlineFormatted`',
      )
      expect(table).toContain(
        'o.`resident_email` AS `Email`,' +
          ' (b.`id` IS NULL AND o.`is_resident`) AS `ContactIsNew`,' +
          ` CASE WHEN b.\`id\` IS NOT NULL THEN 'l2'` +
          ` WHEN o.\`is_resident\` THEN 'residentSignup'` +
          ` ELSE 'l2' END AS \`ContactSource\``,
      )
      expect(table).not.toContain("'imported'")
    })

    it('never reaches a resident table when only the upload layer is on', () => {
      const { table } = layered({ overlayUploads: true })

      expect(table).toContain(`${MATCH} matches`)
      expect(table).not.toContain(USER)
      expect(table).not.toContain(SEAT)
      expect(table).not.toContain('residentSignup')
    })

    it('keeps an org with imports reading every overlay row', () => {
      const { table } = layered(both)

      expect(table).toContain(
        ' coalesce(o.`resident_cell_phone`, o.`upload_cell_phone`,',
      )
      expect(table).toContain('o.`upload_email`')
      expect(table).toContain("THEN 'imported'")
    })

    it('counts only upload rows as uploaded, never a resident', () => {
      const marker = (district: DbxDistrict) =>
        contactOverlayTable(district, undefined, {
          bind: createBag().bind,
          includeUploadMarker: true,
        })
      // A resident row carries an id in the overlay too, so presence cannot
      // mean "uploaded": with both layers the marker excludes a resident's
      // row, and with residents alone no row can be an upload at all.
      expect(marker(layered(both))).toContain(
        '(o.`id` IS NOT NULL AND NOT o.`is_resident`) AS `OnUploadedList`',
      )
      expect(marker(layered(residentsOnly))).toContain(
        'false AS `OnUploadedList`',
      )
      expect(marker(layered({ overlayUploads: true }))).toContain(
        '(o.`id` IS NOT NULL) AS `OnUploadedList`',
      )
    })
  })

  it('projects Email and ContactIsNew from the join', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const scope = { district, filters: noFilters() }
    const columns = ['id', 'Email', 'ContactIsNew']

    for (const { sql } of [
      buildPersonSql({ ...scope, columns, id: ID }),
      buildPageSql({ ...scope, columns, take: 1, skip: 0 }),
      buildSampleSql({ ...scope, columns, size: 1, seed: 1, hashDivisor: 1 }),
    ]) {
      expect(sql).toContain(
        'v.`Email` AS `Email`, v.`ContactIsNew` AS `ContactIsNew`',
      )
    }
    const { sql: csv } = buildCsvSql(scope)
    expect(csv).toContain("nvl(CAST(v.`Email` AS STRING), '') AS `Email`")
    expect(csv).toContain(
      "nvl(CAST(v.`ContactIsNew` AS STRING), '') AS `New Contact`",
    )
  })

  it('filters on the overlay email, and counts it per list', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const has = buildScopeSql(createBag(), {
      district,
      filters: parseFilters({ hasEmail: true }),
    })
    const lacks = buildScopeSql(createBag(), {
      district,
      filters: parseFilters({ hasEmail: false }),
    })

    expect(has).toContain('AND v.`Email` IS NOT NULL')
    expect(lacks).toContain('AND v.`Email` IS NULL')
    expect(
      buildListDetailAggregatesSql({ district, filters: noFilters() }).sql,
    ).toContain('COUNT_IF(v.`Email` IS NOT NULL) AS email')
  })

  it('finds no one with an email without the overlay, and reads no Email', () => {
    const has = buildScopeSql(createBag(), {
      district: CONGRESSIONAL,
      filters: parseFilters({ hasEmail: true }),
    })
    const lacks = buildScopeSql(createBag(), {
      district: CONGRESSIONAL,
      filters: parseFilters({ hasEmail: false }),
    })

    expect(has).toContain('AND FALSE')
    expect(lacks).toContain('AND TRUE')
    expect(has).not.toContain('Email')
  })

  it('projects NULL and false without the overlay', () => {
    const scope = { district: CONGRESSIONAL, filters: noFilters() }
    const columns = ['id', 'Email', 'ContactIsNew']

    for (const { sql } of [
      buildPersonSql({ ...scope, columns, id: ID }),
      buildPageSql({ ...scope, columns, take: 1, skip: 0 }),
      buildSampleSql({ ...scope, columns, size: 1, seed: 1, hashDivisor: 1 }),
    ]) {
      expect(sql).toContain(
        'CAST(NULL AS STRING) AS `Email`, false AS `ContactIsNew`',
      )
      expect(sql).not.toContain('v.`Email`')
    }
    const { sql: csv } = buildCsvSql(scope)
    expect(csv).not.toContain('`Email`')
    expect(csv).not.toContain('`New Contact`')
  })

  it('searches the email when the input has an @ and the read has the overlay', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const bag = createBag()

    expect(buildSearchSql(bag, ' Jane@Example.com ', district)).toBe(
      'lower(v.`Email`) = lower(:p0)',
    )
    expect(bag.params).toEqual([
      { name: 'p0', value: 'Jane@Example.com', type: 'STRING' },
    ])
  })

  it('leaves people only an import added out of the Other party', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const filters = parseFilters({ politicalParty: { in: ['Other'] } })
    const other =
      '((v.`Parties_Description` IS NULL OR v.`Parties_Description`' +
      ' NOT IN (:p2, :p3, :p4, :p5, :p6, :p7)) AND NOT v.`ContactIsNew`)'

    for (const { sql } of [
      buildCountSql({ district, filters }),
      buildListDetailAggregatesSql({ district, filters }),
      buildRankPrecinctsSql({ district, filters }),
    ]) {
      expect(sql).toContain(other)
    }
    const { sql: overlap } = buildOverlapCountSql({
      district,
      filters: noFilters(),
      savedFilterSets: [filters],
    })
    expect(overlap).toContain('AND NOT v.`ContactIsNew`)')
  })

  it('keeps the named parties and the Other party as they were', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)

    const { sql } = buildCountSql({
      district,
      filters: parseFilters({ politicalParty: { in: ['Democratic'] } }),
    })
    expect(sql).toMatch(/ AND \(v\.`Parties_Description` IN \(:p2\)\)$/)

    const { sql: plain } = buildCountSql({
      district: CONGRESSIONAL,
      filters: parseFilters({ politicalParty: { in: ['Other'] } }),
    })
    expect(plain).toContain('v.`Parties_Description` IS NULL OR')
    expect(plain).not.toContain('ContactIsNew')
  })

  describe('source filter', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const scopeWith = (target: DbxDistrict, source: string[]) =>
      buildScopeSql(createBag(), {
        district: target,
        filters: parseFilters({ source }),
      })

    it('reads voterFile as people the voter file holds', () => {
      expect(scopeWith(district, ['voterFile'])).toMatch(
        / AND NOT coalesce\(v\.`ContactIsNew`, false\)$/,
      )
    })

    it('reads imported as people only an import added', () => {
      expect(scopeWith(district, ['imported'])).toMatch(
        / AND coalesce\(v\.`ContactIsNew`, false\)$/,
      )
    })

    it('constrains nothing for both or neither', () => {
      const unfiltered = scopeWith(district, [])
      expect(scopeWith(district, ['voterFile', 'imported'])).toBe(unfiltered)
      expect(unfiltered).not.toContain('ContactIsNew')
    })

    it('constrains nothing for all three either', () => {
      // voterFile and imported already cover everyone.
      const unfiltered = scopeWith(district, [])
      expect(
        scopeWith(district, ['voterFile', 'imported', 'residentSignup']),
      ).toBe(unfiltered)
    })

    it('reads residentSignup off the projected source column', () => {
      expect(scopeWith(district, ['residentSignup'])).toMatch(
        / AND v\.`ContactSource` = 'residentSignup'$/,
      )
    })

    it('folds a resident sign-up into the new-contact side', () => {
      // A resident sign-up is a new contact, so it adds nothing to voterFile
      // and nothing to imported, and never emits a redundant OR.
      expect(scopeWith(district, ['voterFile', 'residentSignup'])).toMatch(
        / AND NOT coalesce\(v\.`ContactIsNew`, false\)$/,
      )
      expect(scopeWith(district, ['imported', 'residentSignup'])).toMatch(
        / AND coalesce\(v\.`ContactIsNew`, false\)$/,
      )
    })

    it('without the overlay, matches no one for imported alone and everyone for voterFile', () => {
      expect(scopeWith(CONGRESSIONAL, ['imported'])).toMatch(/ AND FALSE$/)
      expect(scopeWith(CONGRESSIONAL, ['voterFile'])).toBe(
        scopeWith(CONGRESSIONAL, []),
      )
      expect(scopeWith(CONGRESSIONAL, ['imported'])).not.toContain(
        'ContactIsNew',
      )
    })

    it('matches no one for a resident sign-up without the overlay', () => {
      expect(scopeWith(CONGRESSIONAL, ['residentSignup'])).toMatch(
        / AND FALSE$/,
      )
    })
  })

  it('counts everyone and, of them, the new contacts in the list detail', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const { sql } = buildListDetailAggregatesSql({
      district,
      filters: noFilters(),
      countNewContacts: true,
    })
    const isNew = 'coalesce(v.`ContactIsNew`, false)'

    expect(sql).toMatch(/^SELECT COUNT\(\*\) AS count,/)
    expect(sql).toContain(
      'COUNT_IF(v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL) AS sms,',
    )
    expect(sql).toContain('COUNT_IF(v.`Email` IS NOT NULL) AS email,')
    expect(sql).toContain(` COUNT_IF(${isNew}) AS new_count,`)
    expect(sql).toContain(
      `COUNT_IF(v.\`VoterTelephones_CellPhoneFormatted\` IS NOT NULL AND ${isNew}) AS new_sms,`,
    )
    expect(sql).toContain(
      `COUNT_IF(v.\`Email\` IS NOT NULL AND ${isNew}) AS new_email FROM `,
    )
    const columns = sql.slice(0, sql.indexOf(' FROM '))
    expect(columns.match(/ AS (\w+)/g)).toEqual([
      ' AS count',
      ' AS avgAge',
      ' AS avgIncome',
      ' AS sms',
      ' AS robocall',
      ' AS phoneBanking',
      ' AS doorKnocking',
      ' AS email',
      ' AS new_count',
      ' AS new_sms',
      ' AS new_robocall',
      ' AS new_phoneBanking',
      ' AS new_doorKnocking',
      ' AS new_email',
    ])
  })

  it('counts the new contacts beside the count, never by household', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const isNew = 'coalesce(v.`ContactIsNew`, false)'

    expect(
      buildCountSql({ district, filters: noFilters(), countNewContacts: true })
        .sql,
    ).toMatch(
      new RegExp(
        `^SELECT COUNT\\(\\*\\) AS voter_count, COUNT_IF\\(${isNew.replace(/[()`.]/g, '\\$&')}\\) AS new_count FROM `,
      ),
    )
    expect(
      buildCountSql({
        district,
        filters: noFilters(),
        countNewContacts: true,
        groupByHousehold: true,
      }).sql,
    ).not.toContain('new_count')
    expect(
      buildCountSql({
        district: CONGRESSIONAL,
        filters: noFilters(),
        countNewContacts: true,
      }).sql,
    ).not.toContain('new_count')
  })

  it('counts no new contacts without the overlay, or when not asked', () => {
    const overlay = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)
    const plain = buildListDetailAggregatesSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      countNewContacts: true,
    }).sql
    const unasked = buildListDetailAggregatesSql({
      district: overlay,
      filters: noFilters(),
    }).sql

    expect(plain).not.toContain('ContactIsNew')
    expect(plain).toMatch(/^SELECT COUNT\(\*\) AS count,/)
    expect(unasked).not.toContain('new_count')
    expect(unasked).toMatch(/^SELECT COUNT\(\*\) AS count,/)
  })

  it('keeps name search for an @ without the overlay', () => {
    const bag = createBag()

    expect(buildSearchSql(bag, 'jane@example.com', CONGRESSIONAL)).toContain(
      'lower(v.`FirstName`) LIKE :p0',
    )
  })

  it('filters a person read by id inside both sides of the join', () => {
    const district = overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)

    const { sql, params } = buildPersonSql({
      district,
      filters: noFilters(),
      columns: ['id'],
      id: ID.toUpperCase(),
    })

    expect(sql).toContain(
      ` FROM (SELECT * FROM ${VOTERS_TABLE}` +
        " WHERE `State` = 'CA' AND `US_Congressional_District` = '29'" +
        ' AND `id` = :p2) b' +
        ' FULL OUTER JOIN (SELECT up.id AS id,',
    )
    expect(sql).toContain(
      ' AND matches.person_id = :p2 GROUP BY matches.person_id',
    )
    expect(sql).toMatch(/ AND v\.`id` = :p2 LIMIT 1$/)
    expect(sql).not.toContain(district.table)
    expect(params.map(({ value }) => value)).toEqual(['CA', '29', ID])
  })

  it('filters by id after dropping new people in another district', () => {
    const district = overlaid(
      CONGRESSIONAL,
      'ffffffff-0000-0000-0000-000000000000',
    )

    const { sql } = buildPersonSql({
      district,
      filters: noFilters(),
      columns: ['id'],
      id: ID,
    })

    expect(sql).toContain(
      ' AND matches.person_id = :p2 GROUP BY matches.person_id',
    )
    expect(sql).toContain(') m WHERE NOT m.is_new) o ON o.`id` = b.`id`)')
  })

  it('reads the plain table for a person without the overlay', () => {
    const { sql } = buildPersonSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      columns: ['id'],
      id: ID,
    })

    expect(sql).toContain(`FROM ${VOTERS_TABLE} v WHERE`)
    expect(sql).not.toContain('FULL OUTER JOIN')
  })

  it('projects Registered_Voter by dataset', () => {
    const columns = ['Registered_Voter']
    const project = (district: DbxDistrict) =>
      buildPageSql({
        district,
        filters: noFilters(),
        columns,
        take: 1,
        skip: 0,
      }).sql

    expect(project(CONGRESSIONAL)).toContain(
      'SELECT true AS `Registered_Voter`',
    )
    expect(
      project(overlaid(CONGRESSIONAL, CONGRESSIONAL.districtId)),
    ).toContain(
      'SELECT if(v.`ContactIsNew`, CAST(NULL AS BOOLEAN), true)' +
        ' AS `Registered_Voter`',
    )
    const constituents: DbxDistrict = {
      ...CONGRESSIONAL,
      dataset: { base: 'constituents' },
      table: CONSTITUENTS_TABLE,
    }
    expect(project(constituents)).toContain(
      'SELECT v.`Registered_Voter` AS `Registered_Voter`',
    )
    expect(project(overlaid(constituents, CONGRESSIONAL.districtId))).toContain(
      'SELECT v.`Registered_Voter` AS `Registered_Voter`',
    )
  })
})

describe('buildFilterSetCountsSql', () => {
  const PERSON_A = '11111111-1111-4111-8111-111111111111'
  const PERSON_B = '22222222-2222-4222-8222-222222222222'
  const district: DbxDistrict = (() => {
    const identity = {
      ...CONGRESSIONAL,
      dataset: {
        base: 'voters' as const,
        overlayOrgSlug: 'campaign-1',
        overlayDistrictId: CONGRESSIONAL.districtId,
      },
    }
    return { ...identity, table: contactOverlayTable(identity) }
  })()
  const emailOnly = parseFilters({ hasEmail: true })

  // A statement with its markers replaced by their values, so two
  // statements that bind in a different order still compare.
  const inline = ({
    sql,
    params,
  }: {
    sql: string
    params: { name: string; value: string | null }[]
  }) =>
    [...params]
      .reverse()
      .reduce(
        (text, { name, value }) =>
          text.split(`:${name}`).join(value === null ? 'NULL' : `'${value}'`),
        sql,
      )

  const sets = [
    { filters: emailOnly },
    {
      filters: parseFilters({
        hasEmail: true,
        politicalParty: { eq: 'Democratic' },
        ageInt: { gte: 30, lte: 50 },
      }),
      search: 'maria lopez',
    },
    {
      filters: parseFilters({
        hasEmail: true,
        voterStatus: { in: ['Super', 'Likely'] },
        id: { notIn: [PERSON_B] },
      }),
      idOverrides: { include: [PERSON_A] },
      contactsMadeIdOverrides: { exclude: [PERSON_B] },
    },
    {
      filters: parseFilters({
        hasEmail: true,
        independentAffinity: { eq: 'Yes' },
      }),
      affinityColumn: 'Voter_Independent_Affinity' as const,
      search: 'someone@example.com',
    },
  ]

  it('counts each set the way buildCountSql counts it alone', () => {
    const batch = inline(
      buildFilterSetCountsSql({ district, filters: emailOnly, sets }),
    )
    const where = batch.slice(
      batch.lastIndexOf(' v WHERE ') + ' v WHERE '.length,
    )
    const emailClause = ' AND v.`Email` IS NOT NULL'
    expect(where.endsWith(emailClause)).toBe(true)
    const scope = where.slice(0, -emailClause.length)
    const predicates = batch
      .slice('SELECT '.length, batch.indexOf(' FROM '))
      .split(/\) AS count_\d+(?:, )?/)
      .filter(Boolean)
      .map((count) => count.replace(/^COUNT_IF\(/, ''))
    expect(predicates).toHaveLength(sets.length)

    sets.forEach((set, i) => {
      const alone = inline(buildCountSql({ district, ...set }))
      const aloneWhere = alone.slice(
        alone.lastIndexOf(' v WHERE ') + ' v WHERE '.length,
      )
      const predicate = predicates[i]
      expect(predicate).toBeDefined()
      // Every set carries the shared email filter itself, so narrowing the
      // scan by it removes no one the set would count.
      expect(predicate).toContain('v.`Email` IS NOT NULL')
      expect(aloneWhere).toBe(`${scope} AND ${predicate}`)
      expect(
        alone.slice(alone.indexOf(' FROM '), alone.lastIndexOf(' v WHERE ')),
      ).toBe(
        batch.slice(batch.indexOf(' FROM '), batch.lastIndexOf(' v WHERE ')),
      )
    })
  })

  it('binds every value a set carries rather than inlining it', () => {
    const { sql, params } = buildFilterSetCountsSql({
      district,
      filters: emailOnly,
      sets,
    })
    expect(sql).not.toContain('maria')
    expect(sql).not.toContain('Democratic')
    expect(sql).not.toContain('someone@example.com')
    expect(params.map(({ value }) => value)).toEqual(
      expect.arrayContaining(['%maria%', '%lopez%', 'someone@example.com']),
    )
    expect(sql.match(/COUNT_IF\(/g)).toHaveLength(sets.length)
  })

  it('counts a set with no filters of its own as everyone in the scan', () => {
    const { sql } = buildFilterSetCountsSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      sets: [{ filters: noFilters() }],
    })
    expect(sql).toBe(
      'SELECT COUNT_IF(TRUE) AS count_0 FROM ' +
        VOTERS_TABLE +
        ' v WHERE v.`State` = :p0 AND v.`US_Congressional_District` = :p1',
    )
  })
})

describe('buildFilterSetHouseholdCountsSql', () => {
  const emailOnly = parseFilters({ hasEmail: true })

  it('counts distinct physical households over the pack row gate', () => {
    const { sql } = buildFilterSetHouseholdCountsSql({
      district: CONGRESSIONAL,
      filters: noFilters(),
      sets: [
        { filters: noFilters() },
        {
          filters: parseFilters({
            hasEmail: true,
            id: { in: ['11111111-1111-4111-8111-111111111111'] },
          }),
        },
      ],
    })

    expect(sql).toContain('COUNT(DISTINCT CASE WHEN TRUE THEN concat_ws(')
    expect(sql).toContain('COUNT(DISTINCT CASE WHEN')
    expect(sql).toContain('v.`Residence_Addresses_LatLongAccuracy`')
    expect(sql).toContain("= 'GeoMatchRooftop'")
    expect(sql).toContain(
      'CAST(v.`Residence_Addresses_Latitude` AS DOUBLE) IS NOT NULL',
    )
    expect(sql).toContain(
      'CAST(v.`Residence_Addresses_Longitude` AS DOUBLE) IS NOT NULL',
    )
    expect(sql).toContain('AS count_0')
    expect(sql).toContain('AS count_1')
    expect(sql).not.toContain('COUNT_IF(')
  })

  it('binds a set search and filters rather than inlining them', () => {
    const { sql, params } = buildFilterSetHouseholdCountsSql({
      district: CONGRESSIONAL,
      filters: emailOnly,
      sets: [{ filters: emailOnly, search: 'maria lopez' }],
    })
    expect(sql).not.toContain('maria')
    expect(params.map(({ value }) => value)).toContain('%maria%')
  })
})
