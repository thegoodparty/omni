import { describe, expect, it } from 'vitest'
import {
  buildDistrictStatsSql,
  districtStatsCountFlags,
  mapDistrictStatsRows,
} from './databricksDistrictStatsSql.util'
import { VALUE_MAPPERS } from '../utils/valueMappers.util'
import type { DbxDistrict } from './databricksVoterSql.util'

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

const sqlFor = (district = DISTRICT) => buildDistrictStatsSql(district).sql

describe('buildDistrictStatsSql', () => {
  it('is one statement over one scan', () => {
    const sql = sqlFor()

    expect(sql).toContain('GROUPING SETS')
    expect(sql.match(/FROM goodparty_data_catalog/g)).toHaveLength(1)
    expect(sql).not.toContain(';')
  })

  it('emits a grouping set per dimension plus the grand total', () => {
    expect(sqlFor()).toContain(
      'GROUPING SETS ((age), (education), (homeowner), ' +
        '(presenceOfChildren), (estimatedIncomeRange), ())',
    )
  })

  it('scopes on state and the district type column, bound as parameters', () => {
    const { sql, params } = buildDistrictStatsSql(DISTRICT)

    expect(sql).toContain('v.`State` = :p0')
    expect(sql).toContain('v.`Water_District` = :p1')
    expect(params.map((p) => p.value)).toEqual(['WA', 'EAST WENATCHEE WATER'])
  })

  it('drops the district predicate for a state district', () => {
    const sql = sqlFor({
      ...DISTRICT,
      districtType: 'State',
      districtName: 'WA',
      useVoterOnlyPath: true,
      dataset: { base: 'voters' },
      table: VOTERS_TABLE,
    })

    expect(sql).toContain('v.`State` = :p0')
    expect(sql).not.toContain('v.`State` = :p1')
  })

  // The stats labels are derived from VALUE_MAPPERS rather than restated, so a
  // change to the filter vocabulary cannot silently relabel a stats bucket.
  // This asserts the direction of that derivation for every mapped dimension.
  it.each([
    ['educationLevel', 'College Degree'],
    ['educationLevel', 'High School Diploma'],
    ['educationLevel', 'Some College'],
    ['educationLevel', 'Graduate Degree'],
    ['educationLevel', 'Technical School'],
    ['educationLevel', 'None'],
    ['presenceOfChildren', 'Yes'],
    ['presenceOfChildren', 'No'],
    ['homeowner', 'No'],
  ] as const)('maps %s label %s from VALUE_MAPPERS', (mapper, label) => {
    const raw = VALUE_MAPPERS[mapper](label)
    const values = Array.isArray(raw) ? raw : [raw]
    for (const value of values) {
      expect(sqlFor()).toContain(`WHEN '${value}' THEN '${label}'`)
    }
  })

  it("folds both homeowner raw values into 'Yes'", () => {
    const sql = sqlFor()

    expect(sql).toContain("WHEN 'Home Owner' THEN 'Yes'")
    expect(sql).toContain("WHEN 'Probable Home Owner' THEN 'Yes'")
  })

  // The stats table publishes income labels with an en dash. A hyphen here
  // would read as a disagreement on every district the dual read compares.
  it('labels income bands with an en dash', () => {
    const sql = sqlFor()

    expect(sql).toContain("THEN '75k–100k'")
    expect(sql).toContain("THEN '100k–125k'")
    expect(sql).not.toContain("THEN '75k-100k'")
  })

  // An age below the ranges must not fall through into the open-ended top
  // bucket: 51+ inflation is invisible in the output, unlike an Unknown count.
  it('buckets an under-18 age as Unknown rather than 51+', () => {
    const sql = sqlFor()

    expect(sql).toContain("WHEN v.`Age_Int` < 18 THEN 'Unknown'")
    expect(sql.indexOf('< 18')).toBeLessThan(sql.indexOf("ELSE '51+'"))
  })

  it('covers the income band the mirrored table publishes', () => {
    const sql = sqlFor()

    for (const ceiling of [
      15000, 25000, 35000, 50000, 75000, 100000, 125000, 150000, 175000, 200000,
      250000,
    ]) {
      expect(sql).toContain(`< ${ceiling} THEN`)
    }
    expect(sql).toContain("ELSE '250k+'")
  })

  describe('counting new contacts', () => {
    const OVERLAID: DbxDistrict = {
      ...DISTRICT,
      dataset: {
        base: 'voters',
        overlayOrgSlug: 'campaign-1',
        overlayDistrictId: DISTRICT.districtId,
        overlayUploads: true,
      },
    }

    it('counts everyone, and of them the new contacts', () => {
      const { sql } = buildDistrictStatsSql(OVERLAID, {
        countNewContacts: true,
      })

      expect(sql).toContain(
        ', coalesce(v.`ContactIsNew`, false) AS is_new FROM ',
      )
      expect(sql).toContain(
        'COUNT(*) AS count, COUNT(cell) AS with_cell,' +
          ' COUNT_IF(is_new) AS new_count FROM scoped',
      )
    })

    it('reads as before when not asked, or without the overlay', () => {
      const plain = sqlFor()

      expect(buildDistrictStatsSql(OVERLAID).sql).toBe(plain)
      expect(
        buildDistrictStatsSql(DISTRICT, { countNewContacts: true }).sql,
      ).toBe(plain)
      expect(plain).toContain('COUNT(*) AS count, COUNT(cell) AS with_cell')
      expect(plain).not.toContain('is_new')
    })
  })

  describe('counting resident sign-ups', () => {
    const RESIDENTS: DbxDistrict = {
      ...DISTRICT,
      dataset: {
        base: 'constituents',
        overlayOrgSlug: 'eo-1',
        overlayDistrictId: DISTRICT.districtId,
        residentLayer: true,
      },
    }

    it('counts everyone, and of them the residents who signed up', () => {
      const { sql } = buildDistrictStatsSql(RESIDENTS, {
        countResidentSignups: true,
      })

      expect(sql).toContain(', v.`ContactSource` AS contact_source FROM ')
      expect(sql).toContain(
        " COUNT_IF(contact_source = 'residentSignup') AS resident_count",
      )
    })

    // Serve sets only this one, so the statement must carry no `new_count` in
    // front of `resident_count`; the mapper is told which columns exist.
    it('emits no new_count column when only residents are counted', () => {
      const { sql } = buildDistrictStatsSql(RESIDENTS, {
        countResidentSignups: true,
      })

      expect(sql).not.toContain('new_count')
      expect(
        districtStatsCountFlags(RESIDENTS, {
          countResidentSignups: true,
        }),
      ).toEqual({ countNew: false, countResidents: true })
    })

    it('reads as before when not asked, or without the layer', () => {
      const plain = sqlFor()

      expect(buildDistrictStatsSql(RESIDENTS).sql).toBe(plain)
      expect(
        buildDistrictStatsSql(DISTRICT, { countResidentSignups: true }).sql,
      ).toBe(plain)
      expect(plain).not.toContain('contact_source')
    })
  })
})

describe('mapDistrictStatsRows', () => {
  const rows = [
    ['TOTAL', 'all', '200', '80'],
    ['age', '51+', '150', null],
    ['age', '18-25', '50', null],
    ['education', 'Unknown', '200', null],
  ]

  it('reads both totals from the grand-total row', () => {
    const stats = mapDistrictStatsRows('d-1', rows)

    expect(stats?.totalConstituents).toBe(200)
    expect(stats?.totalConstituentsWithCellPhone).toBe(80)
  })

  it('derives percent from the total', () => {
    const stats = mapDistrictStatsRows('d-1', rows)

    expect(stats?.buckets.age).toEqual([
      { label: '51+', count: 150, percent: 75 },
      { label: '18-25', count: 50, percent: 25 },
    ])
  })

  it('rounds percent to two decimals', () => {
    const stats = mapDistrictStatsRows('d-1', [
      ['TOTAL', 'all', '22547', '11483'],
      ['age', 'Unknown', '3', null],
    ])

    expect(stats?.buckets.age[0]?.percent).toBe(0.01)
  })

  it('orders buckets by descending count', () => {
    const stats = mapDistrictStatsRows('d-1', [
      ['TOTAL', 'all', '10', '0'],
      ['age', '18-25', '2', null],
      ['age', '51+', '8', null],
    ])

    expect(stats?.buckets.age.map((b) => b.label)).toEqual(['51+', '18-25'])
  })

  // Absence is load-bearing: a district with no constituents has to read as
  // "no stats", the same as a missing mirrored row, because the product gates
  // on that rather than rendering zeros.
  it('returns null when the scan finds no voters', () => {
    expect(mapDistrictStatsRows('d-1', [['TOTAL', 'all', '0', '0']])).toBeNull()
  })

  it('returns null for an empty result', () => {
    expect(mapDistrictStatsRows('d-1', [])).toBeNull()
  })

  it('reads the new contacts count from the grand-total row', () => {
    const stats = mapDistrictStatsRows(
      'd-1',
      [
        ['TOTAL', 'all', '200', '80', '14'],
        ['age', '51+', '150', null, '0'],
        ['age', 'Unknown', '50', null, '14'],
      ],
      null,
      { countNew: true },
    )

    expect(stats?.totalConstituents).toBe(200)
    expect(stats?.totalConstituentsWithCellPhone).toBe(80)
    expect(stats?.newContactsCount).toBe(14)
    expect(stats?.buckets.age.map((b) => b.label)).toEqual(['51+', 'Unknown'])
  })

  it('reads a resident count with no new-contacts column in front of it', () => {
    // Serve counts residents and never new contacts, so the statement carries
    // no `new_count` and the resident count is the fifth column. Reading it
    // off a fixed position would call it a new-contacts count.
    const stats = mapDistrictStatsRows(
      'd-1',
      [
        ['TOTAL', 'all', '200', '80', '5'],
        ['age', '51+', '150', null, '0'],
      ],
      null,
      { countResidents: true },
    )

    expect(stats?.residentSignupCount).toBe(5)
    expect(stats?.newContactsCount).toBeUndefined()
  })

  it('reads both counts when both columns are present', () => {
    const stats = mapDistrictStatsRows(
      'd-1',
      [
        ['TOTAL', 'all', '200', '80', '14', '5'],
        ['age', '51+', '150', null, '0', '0'],
      ],
      null,
      { countNew: true, countResidents: true },
    )

    expect(stats?.newContactsCount).toBe(14)
    expect(stats?.residentSignupCount).toBe(5)
  })

  it('carries no new contacts count when not asked for', () => {
    expect(mapDistrictStatsRows('d-1', rows)).not.toHaveProperty(
      'newContactsCount',
    )
    expect(mapDistrictStatsRows('d-1', rows)).not.toHaveProperty(
      'residentSignupCount',
    )
  })

  it('ignores a dimension it does not publish', () => {
    const stats = mapDistrictStatsRows('d-1', [
      ...rows,
      ['somethingElse', 'x', '1', null],
    ])

    expect(Object.keys(stats?.buckets ?? {})).toEqual([
      'age',
      'education',
      'homeowner',
      'presenceOfChildren',
      'estimatedIncomeRange',
    ])
  })
})
