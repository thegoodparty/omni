import { describe, expect, it } from 'vitest'
import {
  ACS_COUNT_COLUMNS,
  ACS_COUNT_KEYS,
  BLOCK_GROUP_DEMOGRAPHICS_TABLE,
  buildAnswerCellsSql,
  buildDistrictCellsSql,
  buildDistrictCensusSql,
  buildDistrictCompositionSql,
  buildDistrictTractAdultsSql,
  buildPoolCellsSql,
  buildReachHomesSql,
  buildReachPeopleSql,
  buildRespondentCellsSql,
  buildTractGridCellsSql,
  buildPlaceBubblesSql,
  mapPlaceBubbles,
  MAX_UNHEARD_AREAS,
  PLACE_AREA_CELLS,
  buildTractPlacesSql,
  buildThemeCellsSql,
  CENSUS_TABLE,
  DISTRICT_DEMOGRAPHICS_TABLE,
  mapAnswerCells,
  mapDistrictCells,
  mapGridCells,
  mapReachHomes,
  mapRespondentCells,
  mapThemeCells,
  mapTractAdults,
  mapTractPlaces,
  sampleWeightSql,
} from './districtCensusSql.util'
import { createBag, type DbxDistrict } from './databricksVoterSql.util'
import { filtersSchema } from '../schemas/filters.schema'

const VOTERS_TABLE = 'goodparty_data_catalog.mart_gp_api.gp_api_voters'

const DISTRICT: DbxDistrict = {
  districtId: 'd-1',
  state: 'WA',
  districtType: 'Water_District',
  districtName: 'EAST WENATCHEE WATER',
  useVoterOnlyPath: false,
  dataset: { base: 'voters' },
  table: VOTERS_TABLE,
}

describe('buildDistrictCensusSql', () => {
  it('selects district_population from the census mart table', () => {
    const { sql } = buildDistrictCensusSql(DISTRICT)

    expect(sql).toContain(`SELECT district_population FROM ${CENSUS_TABLE}`)
    expect(CENSUS_TABLE).toBe(
      'goodparty_data_catalog.mart_gp_api.gp_api_district_census_stats',
    )
  })

  // All three grain values are bound parameters, never spliced into the
  // statement -- unlike buildScopeSql's district column, district_type here
  // is a value in the row, not an identifier, so nothing needs the
  // SAFE_IDENTIFIER guard.
  it('binds all three grain values as parameters, not interpolated', () => {
    const { sql, params } = buildDistrictCensusSql(DISTRICT)

    expect(sql).toBe(
      `SELECT district_population FROM ${CENSUS_TABLE}` +
        ' WHERE state_postal_code = :p0' +
        ' AND district_type = :p1' +
        ' AND district_name = :p2',
    )
    expect(params).toEqual([
      { name: 'p0', value: 'WA', type: 'STRING' },
      { name: 'p1', value: 'Water_District', type: 'STRING' },
      { name: 'p2', value: 'EAST WENATCHEE WATER', type: 'STRING' },
    ])
    expect(sql).not.toContain('WA')
    expect(sql).not.toContain('Water_District')
    expect(sql).not.toContain('EAST WENATCHEE WATER')
  })
})

const PERSON_ID = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c4'

describe('buildDistrictCompositionSql', () => {
  it('reads the ACS counts from the district demographics mart, keyed and bound like the census lookup', () => {
    const { sql, params } = buildDistrictCompositionSql(DISTRICT)

    expect(DISTRICT_DEMOGRAPHICS_TABLE).toBe(
      'goodparty_data_catalog.mart_gp_api.gp_api_district_census_demographics',
    )
    expect(sql).toContain(`FROM ${DISTRICT_DEMOGRAPHICS_TABLE} d`)
    expect(sql).toContain(
      ' WHERE d.state_postal_code = :p0 AND d.district_type = :p1' +
        ' AND d.district_name = :p2',
    )
    expect(params.map((p) => p.value)).toEqual([
      'WA',
      'Water_District',
      'EAST WENATCHEE WATER',
    ])
    expect(sql).not.toContain('_moe')
  })

  it('selects one column per ACS count key, in key order', () => {
    const { sql } = buildDistrictCompositionSql(DISTRICT)
    const selected = sql
      .slice('SELECT '.length, sql.indexOf(' FROM'))
      .split(', ')
    expect(selected).toEqual(
      ACS_COUNT_KEYS.map((key) => `d.${ACS_COUNT_COLUMNS[key]}`),
    )
    expect(selected).toContain('d.households_income_under_10k')
    expect(selected).toContain('d.households_income_200k_plus')
    expect(selected).toContain('d.population_male_18_to_24')
    expect(selected).toContain('d.population_female_18_plus')
    expect(ACS_COUNT_KEYS).toHaveLength(48)
  })
})

describe('buildRespondentCellsSql', () => {
  it('reads counts per age band, gender, tenure, tract and race, never a person', () => {
    const { sql } = buildRespondentCellsSql(DISTRICT, [PERSON_ID])

    expect(sql).toContain(`FROM ${VOTERS_TABLE} v`)
    expect(sql).toContain('count(*) AS respondents')
    expect(sql).toContain('GROUP BY 1, 2, 3, 4, 5')
    expect(sql).toContain(
      "CASE WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'European' THEN 'white'",
    )
    expect(sql).toContain("= 'Likely African-American' THEN 'black'")
    expect(sql).toContain("= 'Hispanic and Portuguese' THEN 'hispanic'")
    expect(sql).toContain("= 'East and South Asian' THEN 'asian'")
    expect(sql).toContain("= 'Other' THEN 'other' END AS race")
    expect(sql).toContain(PERSON_ID)
    expect(sql).toContain("THEN '65plus'")
    expect(sql).toContain("THEN 'renter'")
    expect(sql).not.toMatch(/FirstName|LastName|Phone|Address/)
  })

  it('bands age like the census, oldest first so each age takes its highest band', () => {
    const { sql } = buildRespondentCellsSql(DISTRICT, [PERSON_ID])

    expect(sql).toContain(
      "CASE WHEN v.`Age_Int` >= 65 THEN '65plus'" +
        " WHEN v.`Age_Int` >= 55 THEN '55to64'" +
        " WHEN v.`Age_Int` >= 45 THEN '45to54'" +
        " WHEN v.`Age_Int` >= 35 THEN '35to44'" +
        " WHEN v.`Age_Int` >= 25 THEN '25to34'" +
        " WHEN v.`Age_Int` >= 18 THEN '18to24' END AS age_band",
    )
  })
})

describe('buildPoolCellsSql', () => {
  it('counts the people a filter matches per age band, gender, tract and race', () => {
    const { sql, params } = buildPoolCellsSql({
      district: DISTRICT,
      filters: filtersSchema.parse({
        hasCellPhone: true,
        id: { notIn: [PERSON_ID] },
      }),
    })

    expect(sql).toMatch(
      /^SELECT CASE WHEN .* AS age_band, CASE WHEN .* AS gender, substr\(v\.`Census_Block_Group_Geoid`, 1, 11\) AS tract, CASE WHEN .* AS race, count\(\*\) AS people FROM /,
    )
    expect(sql).toContain(`FROM ${VOTERS_TABLE} v WHERE v.\`State\` = :p0`)
    expect(sql).toContain('v.`VoterTelephones_CellPhoneFormatted` IS NOT NULL')
    expect(sql).toContain("= 'Likely African-American' THEN 'black'")
    expect(sql.endsWith(' GROUP BY 1, 2, 3, 4')).toBe(true)
    expect(sql).not.toContain('tenure')
    expect(sql).not.toMatch(/FirstName|LastName|AddressLine/)
    expect(params[0]).toEqual({ name: 'p0', value: 'WA', type: 'STRING' })
    expect(sql).toContain(PERSON_ID)
  })
})

describe('buildDistrictCellsSql', () => {
  it('counts the district by age band, gender, tract and race, never a person', () => {
    const { sql, params } = buildDistrictCellsSql(DISTRICT)

    expect(sql).toBe(
      "SELECT CASE WHEN v.`Age_Int` >= 65 THEN '65plus'" +
        " WHEN v.`Age_Int` >= 55 THEN '55to64'" +
        " WHEN v.`Age_Int` >= 45 THEN '45to54'" +
        " WHEN v.`Age_Int` >= 35 THEN '35to44'" +
        " WHEN v.`Age_Int` >= 25 THEN '25to34'" +
        " WHEN v.`Age_Int` >= 18 THEN '18to24' END AS age_band," +
        " CASE WHEN v.`Gender` = 'M' THEN 'male'" +
        " WHEN v.`Gender` = 'F' THEN 'female' END AS gender," +
        ' substr(v.`Census_Block_Group_Geoid`, 1, 11) AS tract,' +
        " CASE WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'European' THEN 'white'" +
        " WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'Likely African-American'" +
        " THEN 'black'" +
        " WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'Hispanic and Portuguese'" +
        " THEN 'hispanic'" +
        " WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'East and South Asian'" +
        " THEN 'asian'" +
        " WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'Other' THEN 'other' END" +
        ' AS race, count(*) AS people' +
        ` FROM ${VOTERS_TABLE} v` +
        ' WHERE v.`State` = :p0 AND v.`Water_District` = :p1' +
        ' GROUP BY 1, 2, 3, 4',
    )
    expect(params.map((p) => p.value)).toEqual(['WA', 'EAST WENATCHEE WATER'])
  })

  it('reads the people table the district was resolved with', () => {
    const constituents =
      'goodparty_data_catalog.mart_gp_api.gp_api_constituents'
    const { sql } = buildDistrictCellsSql({
      ...DISTRICT,
      dataset: { base: 'constituents' },
      table: constituents,
    })
    expect(sql).toContain(`FROM ${constituents} v WHERE`)
  })
})

describe('buildAnswerCellsSql', () => {
  const YES = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c1'
  const MIXED = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c2'
  const NO = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c3'

  it('sums yeses and answers per cell over the given people only', () => {
    const { sql, params } = buildAnswerCellsSql(DISTRICT, [
      { personId: YES, yes: 1 },
      { personId: MIXED, yes: 0.5 },
      { personId: NO, yes: 0 },
    ])

    expect(sql).toContain(
      `sum(CASE WHEN v.\`id\` IN ('${YES}') THEN CAST(:p2 AS DOUBLE)` +
        ` WHEN v.\`id\` IN ('${MIXED}') THEN CAST(:p3 AS DOUBLE)` +
        ' ELSE 0.0 END) AS yes, count(*) AS answers',
    )
    expect(sql).toContain(`v.\`id\` IN ('${YES}', '${MIXED}', '${NO}')`)
    expect(sql).toContain(' AS race,')
    expect(sql).toContain('GROUP BY 1, 2, 3, 4')
    expect(sql).not.toMatch(/FirstName|LastName|Phone|Address/)
    expect(params.map((p) => p.value)).toEqual([
      'WA',
      'EAST WENATCHEE WATER',
      '1',
      '0.5',
    ])
  })

  it('reads every answer as no when nobody said yes', () => {
    const { sql } = buildAnswerCellsSql(DISTRICT, [{ personId: NO, yes: 0 }])
    expect(sql).toContain('sum(0.0) AS yes')
  })

  it('refuses an id it could not inline safely', () => {
    expect(() =>
      buildAnswerCellsSql(DISTRICT, [{ personId: "x' OR 1=1", yes: 1 }]),
    ).toThrow()
  })
})

describe('buildThemeCellsSql', () => {
  const A = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c1'
  const B = '0b9d1c2e-3f4a-4b5c-8d6e-7f8091a2b3c2'

  it("counts each theme's people per cell, one column per theme", () => {
    const { sql } = buildThemeCellsSql(DISTRICT, [[A, B], [B], []])

    expect(sql).toContain(
      `sum(CASE WHEN v.\`id\` IN ('${A}', '${B}') THEN 1 ELSE 0 END) AS theme_0,` +
        ` sum(CASE WHEN v.\`id\` IN ('${B}') THEN 1 ELSE 0 END) AS theme_1,` +
        ' 0 AS theme_2',
    )
    expect(sql).toContain(`v.\`id\` IN ('${A}', '${B}')`)
    expect(sql).toContain('GROUP BY 1, 2, 3, 4')
    expect(sql).not.toMatch(/FirstName|LastName|Phone|Address/)
  })

  it('refuses an id it could not inline safely', () => {
    expect(() => buildThemeCellsSql(DISTRICT, [["x' OR 1=1"]])).toThrow()
  })
})

describe('mapThemeCells', () => {
  it("reads each theme's count after the cell's values", () => {
    expect(
      mapThemeCells([['65plus', 'female', null, 'asian', '2', '0']]),
    ).toEqual([
      {
        ageBand: '65plus',
        gender: 'female',
        tract: null,
        race: 'asian',
        themes: [2, 0],
      },
    ])
  })
})

describe('mapDistrictCells', () => {
  it('maps each row to a cell, unknowns staying null', () => {
    expect(
      mapDistrictCells([
        ['35to44', 'male', '53017950100', 'hispanic', '12'],
        [null, null, null, null, '3'],
      ]),
    ).toEqual([
      {
        ageBand: '35to44',
        gender: 'male',
        tract: '53017950100',
        race: 'hispanic',
        count: 12,
      },
      { ageBand: null, gender: null, tract: null, race: null, count: 3 },
    ])
  })
})

describe('mapAnswerCells', () => {
  it('keeps a fractional yes', () => {
    expect(
      mapAnswerCells([['65plus', 'female', null, 'asian', '2.5', '4']]),
    ).toEqual([
      {
        ageBand: '65plus',
        gender: 'female',
        tract: null,
        race: 'asian',
        yes: 2.5,
        count: 4,
      },
    ])
  })
})

describe('buildDistrictTractAdultsSql', () => {
  it('sums adults per tract over the block groups the district lives in', () => {
    const { sql } = buildDistrictTractAdultsSql(DISTRICT)

    expect(sql).toContain(`FROM ${BLOCK_GROUP_DEMOGRAPHICS_TABLE} bg`)
    expect(sql).toContain(
      'sum(bg.total_population - bg.population_under_18) AS adults',
    )
    expect(sql).toContain('substr(bg.block_group_geoid, 1, 11)')
    expect(sql).toContain(`FROM ${VOTERS_TABLE} v`)
  })
})

describe('mapRespondentCells', () => {
  it('keeps unknowns as null and counts as numbers', () => {
    expect(
      mapRespondentCells([
        ['65plus', 'female', 'owner', '53017950100', 'black', '4'],
        [null, null, null, null, null, '2'],
      ]),
    ).toEqual([
      {
        ageBand: '65plus',
        gender: 'female',
        tenure: 'owner',
        tract: '53017950100',
        race: 'black',
        count: 4,
      },
      {
        ageBand: null,
        gender: null,
        tenure: null,
        tract: null,
        race: null,
        count: 2,
      },
    ])
  })
})

describe('buildTractGridCellsSql', () => {
  it('reads grid squares for the tracts, binding each tract', () => {
    const { sql, params } = buildTractGridCellsSql(
      DISTRICT,
      ['53017950100', '53017950200'],
      0.004,
    )
    expect(sql).toContain('SELECT DISTINCT floor(')
    expect(sql).toContain('/ 0.004) AS grid_row')
    expect(sql).toContain(`FROM ${VOTERS_TABLE} v`)
    expect(params.map((p) => p.value)).toEqual([
      'WA',
      'EAST WENATCHEE WATER',
      '53017950100',
      '53017950200',
    ])
    expect(sql).not.toMatch(/FirstName|LastName|Phone|Address_Line/)
  })
})

describe('buildPlaceBubblesSql', () => {
  it('counts people per tenth-mile cell, one person included, and sends cells only', () => {
    const { sql, params } = buildPlaceBubblesSql(
      DISTRICT,
      ['00000000-0000-4000-8000-000000000001'],
      0.0015,
    )
    expect(sql).toContain('/ 0.0015) AS grid_row')
    expect(sql).toContain("IN ('00000000-0000-4000-8000-000000000001')")
    expect(sql).toContain('sum(people) AS all_people')
    expect(sql).toContain('WHERE c.people > 0')
    const selected = sql.slice(sql.lastIndexOf('SELECT x.'))
    expect(selected).toBe(
      'SELECT x.grid_row, x.grid_col, x.grain, x.people, x.residents,' +
        ' x.area_people, x.area_residents, t.all_people, t.all_residents' +
        ' FROM (SELECT * FROM heard UNION ALL SELECT * FROM unheard) x' +
        ' CROSS JOIN totals t',
    )
    expect(params.map((p) => p.value)).toEqual(['WA', 'EAST WENATCHEE WATER'])
    expect(sql).not.toMatch(/FirstName|LastName|Phone|Address_Line/)
  })

  it("folds a square's unheard residents into its cells with people, by their residents", () => {
    const { sql } = buildPlaceBubblesSql(DISTRICT, [], 0.0015)
    expect(sql).toContain(`floor(grid_row / ${PLACE_AREA_CELLS}) AS area_row`)
    expect(sql).toContain(
      'sum(CASE WHEN people > 0 THEN residents ELSE 0 END)' +
        ' AS heard_residents',
    )
    expect(sql).toContain(
      'c.residents * a.area_residents / a.heard_residents AS residents',
    )
  })

  it('sends a square nobody was heard in as its residents alone, widened to fit', () => {
    const { sql } = buildPlaceBubblesSql(DISTRICT, [], 0.0015)
    expect(sql).toContain('WHERE a.area_people = 0 GROUP BY 1, 2, 3')
    expect(sql).toContain('(VALUES (1), (2), (4), (8), (16), (32), (64))')
    expect(sql).toContain(`squares <= ${MAX_UNHEARD_AREAS} THEN f END`)
    expect(sql).toContain(`${PLACE_AREA_CELLS} * s.f AS grain, 0 AS people`)
    const unheard = sql.slice(
      sql.indexOf('unheard AS ('),
      sql.indexOf('SELECT x.'),
    )
    expect(unheard).not.toContain(' IN (')
    expect(unheard).not.toContain('people >')
  })

  it('refuses an id it cannot inline safely', () => {
    expect(() =>
      buildPlaceBubblesSql(DISTRICT, ["x' OR 1=1 --"], 0.0015),
    ).toThrow()
  })
})

describe('mapPlaceBubbles', () => {
  it('shares each cell and its half-mile square, keeping a cell of one', () => {
    expect(
      mapPlaceBubbles([
        ['23470', '-54930', '1', '9', '100', '9', '400', '10', '1000'],
        ['23471', '-54930', '1', '1', '50', '1', '600', '10', '1000'],
      ]),
    ).toEqual([
      {
        row: 23470,
        col: -54930,
        grain: 1,
        people: 9,
        share: 0.9,
        districtShare: 0.1,
        areaShare: 0.9,
        areaDistrictShare: 0.4,
      },
      {
        row: 23471,
        col: -54930,
        grain: 1,
        people: 1,
        share: 0.1,
        districtShare: 0.05,
        areaShare: 0.1,
        areaDistrictShare: 0.6,
      },
    ])
  })

  it('keeps unheard residents as a square with no people, never as one cell', () => {
    expect(
      mapPlaceBubbles([
        ['4694', '-10986', '5', '0', '250', null, null, '10', '1000'],
        ['23472', '-54930', '1', '0', '50', null, null, '10', '1000'],
        ['23472', '-54930', '3', '0', '50', null, null, '10', '1000'],
      ]),
    ).toEqual([
      {
        row: 4694,
        col: -10986,
        grain: 5,
        people: 0,
        share: 0,
        districtShare: 0.25,
      },
    ])
  })

  it('never passes on an exact point in place of a cell index', () => {
    expect(
      mapPlaceBubbles([
        ['35.20581', '-82.39433', '1', '1', '1', '1', '1', '1', '1000'],
        ['35.20581', '-82.39433', '5', '0', '1', null, null, '1', '1000'],
      ]),
    ).toEqual([])
  })

  it('keeps no wide square that claims people', () => {
    expect(
      mapPlaceBubbles([
        ['4694', '-10986', '5', '2', '250', '2', '250', '10', '1000'],
      ]),
    ).toEqual([])
  })
})

describe('buildTractPlacesSql', () => {
  it('reads each tract mean point and top street, never an address line', () => {
    const { sql, params } = buildTractPlacesSql(DISTRICT, ['53017950100'])
    expect(sql).toContain('round(avg(lat), 3)')
    expect(sql).toContain(
      'PARTITION BY tract ORDER BY count(*) DESC, street, designator',
    )
    expect(sql).toContain('`Residence_Addresses_StreetName`')
    expect(sql).toContain('`Residence_Addresses_Designator`')
    expect(sql).toContain(`FROM ${VOTERS_TABLE} v`)
    expect(params.map((p) => p.value)).toEqual([
      'WA',
      'EAST WENATCHEE WATER',
      '53017950100',
    ])
    expect(sql).not.toMatch(/AddressLine|HouseNumber|FirstName|Phone/)
  })
})

describe('mapTractPlaces', () => {
  it('keeps a tract with no point or street', () => {
    expect(
      mapTractPlaces([
        ['53017950100', '35.59', '-82.55', 'HAYWOOD', 'RD'],
        ['53017950200', null, null, null, null],
      ]),
    ).toEqual([
      {
        tract: '53017950100',
        point: { lat: 35.59, lng: -82.55 },
        street: 'HAYWOOD',
        designator: 'RD',
      },
      { tract: '53017950200', point: null, street: null, designator: null },
    ])
  })
})

describe('mapGridCells', () => {
  it('drops rows without both indexes', () => {
    expect(
      mapGridCells([
        ['9000', '-20000'],
        [null, '1'],
      ]),
    ).toEqual([{ row: 9000, col: -20000 }])
  })
})

describe('mapTractAdults', () => {
  it('drops tracts with no adults or no figure', () => {
    const tracts = mapTractAdults([
      ['53017950100', '1200'],
      ['53017950200', null],
      ['53017950300', '0'],
    ])
    expect([...tracts]).toEqual([['53017950100', 1200]])
  })
})

describe('sampleWeightSql', () => {
  const weights = {
    age: { '35to44': 0.8, '65plus': 2 },
    gender: {},
    tract: { '53017950100': 1, '53017950200': 1.5 },
    race: {},
    minWeight: 0.5,
    maxWeight: 2,
  }

  it('multiplies age and tract factors within the bounds, all bound', () => {
    const bag = createBag()
    const sql = sampleWeightSql(bag, weights)
    expect(sql).toBe(
      'least(CAST(:p7 AS DOUBLE), greatest(CAST(:p6 AS DOUBLE),' +
        " CASE CASE WHEN v.`Age_Int` >= 65 THEN '65plus'" +
        " WHEN v.`Age_Int` >= 55 THEN '55to64'" +
        " WHEN v.`Age_Int` >= 45 THEN '45to54'" +
        " WHEN v.`Age_Int` >= 35 THEN '35to44'" +
        " WHEN v.`Age_Int` >= 25 THEN '25to34'" +
        " WHEN v.`Age_Int` >= 18 THEN '18to24' END" +
        ' WHEN :p0 THEN CAST(:p1 AS DOUBLE)' +
        ' WHEN :p2 THEN CAST(:p3 AS DOUBLE) ELSE 1.0 END *' +
        ' CASE substr(v.`Census_Block_Group_Geoid`, 1, 11)' +
        ' WHEN :p4 THEN CAST(:p5 AS DOUBLE) ELSE 1.0 END))',
    )
    // A factor of 1 and an empty dimension add nothing.
    expect(bag.params.map((p) => p.value)).toEqual([
      '35to44',
      '0.8',
      '65plus',
      '2',
      '53017950200',
      '1.5',
      '0.5',
      '2',
    ])
  })

  it('weighs a run of tracts in a few binds, by GEOID range', () => {
    const bag = createBag()
    const sql = sampleWeightSql(bag, {
      ...weights,
      age: {},
      tract: {},
      tractRanges: [
        { from: '37119000100', to: '37119005500', factor: 2 },
        { from: '37063000100', to: '37063002200', factor: 1 },
      ],
    })
    expect(sql).toBe(
      'least(CAST(:p4 AS DOUBLE), greatest(CAST(:p3 AS DOUBLE),' +
        ' CASE WHEN substr(v.`Census_Block_Group_Geoid`, 1, 11)' +
        ' BETWEEN :p0 AND :p1 THEN CAST(:p2 AS DOUBLE) ELSE 1.0 END))',
    )
    expect(bag.params.map((p) => p.value)).toEqual([
      '37119000100',
      '37119005500',
      '2',
      '0.5',
      '2',
    ])
  })

  it('weighs everyone the same when no factor moves', () => {
    expect(
      sampleWeightSql(createBag(), {
        ...weights,
        age: {},
        tract: { '53017950100': 1 },
      }),
    ).toBe('1.0')
  })

  it('adds a race factor when one moves', () => {
    const bag = createBag()
    const sql = sampleWeightSql(bag, {
      ...weights,
      age: {},
      tract: {},
      race: { black: 1.6, white: 1 },
    })
    expect(sql).toContain(
      "CASE CASE WHEN v.`EthnicGroups_EthnicGroup1Desc` = 'European'",
    )
    expect(sql).toContain('WHEN :p0 THEN CAST(:p1 AS DOUBLE) ELSE 1.0 END')
    expect(bag.params.map((p) => p.value)).toEqual(['black', '1.6', '0.5', '2'])
  })
})

describe('buildReachPeopleSql', () => {
  it('takes a tract with no cell phone on file, leaving out members', () => {
    const { sql, params } = buildReachPeopleSql({
      district: DISTRICT,
      group: { kind: 'tract', tract: '53017950100' },
      channel: 'door',
      excludeIds: [PERSON_ID],
      limit: 10_000,
    })

    expect(sql).toMatch(/^SELECT v\.`id` AS id FROM /)
    expect(sql).toContain('substr(v.`Census_Block_Group_Geoid`, 1, 11) = :p')
    expect(sql).toContain('v.`VoterTelephones_CellPhoneFormatted` IS NULL')
    expect(sql).not.toContain('Landline')
    expect(sql).toContain(PERSON_ID)
    expect(sql).toMatch(/ORDER BY xxhash64\(v\.`id`\), v\.`id` LIMIT :p\d+$/)
    expect(params.map((param) => param.value)).toContain('53017950100')
    expect(params.at(-1)).toMatchObject({ type: 'INT' })
  })

  it('takes an age band with a landline and no cell phone for a call', () => {
    const { sql, params } = buildReachPeopleSql({
      district: DISTRICT,
      group: { kind: 'age', band: '65plus' },
      channel: 'phone',
      excludeIds: [],
      limit: 50,
    })

    expect(sql).toContain("THEN '65plus'")
    expect(sql).toContain(
      'v.`VoterTelephones_CellPhoneFormatted` IS NULL AND v.`VoterTelephones_LandlineFormatted` IS NOT NULL',
    )
    expect(sql).not.toContain('NOT IN')
    expect(params.map((param) => param.value)).toContain('65plus')
  })

  it('takes a precinct by its county and precinct', () => {
    const { sql, params } = buildReachPeopleSql({
      district: DISTRICT,
      group: { kind: 'precinct', county: 'Buncombe', precinct: '01.1' },
      channel: 'door',
      excludeIds: [],
      limit: 50,
    })

    expect(sql).toMatch(/v\.`County` = :p\d+ AND v\.`Precinct` = :p\d+/)
    expect(params.map((param) => param.value)).toEqual(
      expect.arrayContaining(['Buncombe', '01.1']),
    )
  })
})

describe('buildReachHomesSql', () => {
  it('counts homes with no cell phone, of them with a landline, and all homes', () => {
    const { sql } = buildReachHomesSql({
      district: DISTRICT,
      group: { kind: 'gender', value: 'female' },
      excludeIds: [PERSON_ID],
    })

    expect(sql).toMatch(
      /^SELECT count\(DISTINCT CASE WHEN v\.`VoterTelephones_CellPhoneFormatted` IS NULL THEN concat_ws\(.*\) END\) AS no_cell, count\(DISTINCT CASE WHEN .* AND v\.`VoterTelephones_LandlineFormatted` IS NOT NULL THEN .* END\) AS landline, count\(DISTINCT concat_ws\(.*\)\) AS homes FROM /,
    )
    expect(sql).not.toMatch(/FirstName|LastName/)
    expect(sql).toContain(PERSON_ID)
  })

  it('maps the two counts', () => {
    expect(mapReachHomes([['120', '45', '300']])).toEqual({
      noCell: 120,
      landline: 45,
      homes: 300,
    })
    expect(mapReachHomes([])).toEqual({ noCell: 0, landline: 0, homes: 0 })
  })
})
