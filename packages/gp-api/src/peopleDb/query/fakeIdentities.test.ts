import { describe, expect, it, vi } from 'vitest'
import type { PeopleDbxStatementClient } from '../databricks/peopleDbxStatement.client'
import { FAKED_IDENTITY_COLUMNS, projectPeopleColumn } from './fakeIdentities'
import {
  buildPeopleDataStatement,
  type PeopleDataScope,
  queryPeopleData,
} from './peopleDataQuery'

const real = {
  mode: 'win',
  base: 'voters',
  state: 'WY',
  districtType: 'City_Ward',
  districtName: 'CHEYENNE CITY WARD 1',
} as const satisfies PeopleDataScope
const synthetic = { ...real, fakeIdentities: true } as const

const WIN_COLUMNS = [
  'FirstName',
  'LastName',
  'Age',
  'Gender',
  'Residence_Addresses_AddressLine',
  'Residence_Addresses_City',
  'Residence_Addresses_State',
  'Residence_Addresses_Zip',
  'VoterTelephones_CellPhoneFormatted',
  'VoterTelephones_LandlineFormatted',
  'Education_Of_Person',
  'Language_Code',
  'Veteran_Status',
  'Parties_Description',
  'EthnicGroups_EthnicGroup1Desc',
  'VotingPerformanceEvenYearGeneral',
  'VotingPerformanceMinorElection',
]

const innerProjection = (fake: boolean) =>
  WIN_COLUMNS.map((c) => projectPeopleColumn(c, 'scoped_people', fake)).join(
    ', ',
  )

// Every way the read policy lets a model reach an identifying column.
const PATHS = {
  projection:
    'SELECT FirstName, LastName, Residence_Addresses_AddressLine,' +
    ' VoterTelephones_CellPhoneFormatted, VoterTelephones_LandlineFormatted' +
    ' FROM people_data LIMIT 20',
  where:
    "SELECT Age FROM people_data WHERE LastName = 'Smith'" +
    " OR VoterTelephones_CellPhoneFormatted <> '(307) 555-0100'" +
    ' OR Residence_Addresses_AddressLine IS NOT NULL',
  groupBy:
    'SELECT FirstName, COUNT(*) FROM people_data GROUP BY FirstName' +
    ' ORDER BY people_count DESC',
  orderBy:
    'SELECT LastName, VoterTelephones_LandlineFormatted FROM people_data' +
    ' ORDER BY LastName ASC, VoterTelephones_LandlineFormatted DESC LIMIT 5',
}

describe('fake identities for a test-owned organization', () => {
  it.each(FAKED_IDENTITY_COLUMNS)(
    'swaps %s for a stand-in under the same name',
    (column) => {
      const projected = projectPeopleColumn(column, 'scoped_people', true)
      expect(projected).not.toBe(`\`${column}\``)
      expect(projected).toMatch(
        new RegExp(
          `^CASE WHEN scoped_people\\.\`${column}\` IS NULL .+ AS \`${column}\`$`,
        ),
      )
    },
  )

  it('keeps every other column real', () => {
    for (const column of WIN_COLUMNS.filter(
      (c) => !FAKED_IDENTITY_COLUMNS.some((f) => f === c),
    )) {
      expect(projectPeopleColumn(column, 'scoped_people', true)).toBe(
        `\`${column}\``,
      )
    }
  })

  it.each(Object.entries(PATHS))(
    'differs from a real read only in the scoped projection: %s',
    (_, sql) => {
      const fake = buildPeopleDataStatement(sql, synthetic)
      const realRead = buildPeopleDataStatement(sql, real)
      expect(fake.sql).toContain(`FROM (SELECT ${innerProjection(true)} FROM `)
      expect(
        fake.sql.replace(innerProjection(true), innerProjection(false)),
      ).toBe(realRead.sql)
      expect(fake.params).toEqual(realRead.params)
      expect(fake.columns).toEqual(realRead.columns)
      expect(fake.limit).toBe(realRead.limit)
    },
  )

  it('never projects an identifying column raw', () => {
    const { sql } = buildPeopleDataStatement(PATHS.projection, synthetic)
    const inner = sql.slice(
      sql.indexOf('FROM (SELECT ') + 'FROM (SELECT '.length,
      sql.indexOf(' FROM goodparty_data_catalog'),
    )
    for (const column of FAKED_IDENTITY_COLUMNS) {
      expect(inner).not.toMatch(new RegExp(`(^|, )\`${column}\`(,|$)`))
    }
  })

  it('maps the same value to the same stand-in on every read', () => {
    const first = buildPeopleDataStatement(PATHS.groupBy, synthetic).sql
    const second = buildPeopleDataStatement(PATHS.groupBy, {
      ...synthetic,
      districtName: 'ANOTHER WARD',
    }).sql
    expect(first).toBe(buildPeopleDataStatement(PATHS.groupBy, synthetic).sql)
    expect(first).toBe(second)
    expect(first).not.toMatch(/\b(rand|random|uuid|now|current_\w+)\(/i)
    expect(first).toMatch(/xxhash64\('first', scoped_people\.`FirstName`\)/)
  })

  it('draws phones only from 555-0100 through 555-0199', () => {
    for (const column of [
      'VoterTelephones_CellPhoneFormatted',
      'VoterTelephones_LandlineFormatted',
    ]) {
      expect(projectPeopleColumn(column, 'scoped_people', true)).toContain(
        `'555-01', lpad(CAST(pmod(xxhash64('phone', scoped_people.\`${column}\`), 100) AS STRING), 2, '0')`,
      )
    }
  })

  it('leaves counts reading the same rows', () => {
    for (const sql of [
      'SELECT COUNT(*) FROM people_data',
      'SELECT Age, COUNT(*) FROM people_data WHERE Age >= 30 GROUP BY Age',
    ]) {
      const fake = buildPeopleDataStatement(sql, synthetic)
      const realRead = buildPeopleDataStatement(sql, real)
      expect(
        fake.sql.replace(innerProjection(true), innerProjection(false)),
      ).toBe(realRead.sql)
      expect(fake.params).toEqual(realRead.params)
    }
  })

  it('swaps the uploaded values a Serve overlay brings in too', () => {
    const scope = {
      ...synthetic,
      mode: 'serve',
      base: 'constituents',
      overlay: {
        organizationSlug: 'eo-synthetic',
        districtId: 'district-1',
        uploads: true,
      },
    } as const
    const { sql } = buildPeopleDataStatement(PATHS.projection, scope)
    expect(sql).toContain('FULL OUTER JOIN')
    expect(sql).toContain(
      projectPeopleColumn(
        'VoterTelephones_CellPhoneFormatted',
        'scoped_people',
        true,
      ),
    )
  })

  it.each([
    'SELECT FirstName AS name FROM people_data',
    'SELECT MAX(LastName) FROM people_data',
    'SELECT MIN(VoterTelephones_CellPhoneFormatted) FROM people_data',
    'SELECT lower(FirstName) FROM people_data',
    "SELECT Age FROM people_data WHERE LastName LIKE 'S%'",
    'SELECT COUNT(DISTINCT LastName) FROM people_data',
    'SELECT Age FROM people_data ORDER BY LastName',
  ])('still refuses %s', (sql) => {
    expect(() => buildPeopleDataStatement(sql, synthetic)).toThrow()
  })

  it('passes the stand-ins back in the same shape', async () => {
    const columns = ['FirstName', 'LastName']
    const rows = [['Barbara', 'Lee']]
    const query = vi
      .fn<PeopleDbxStatementClient['query']>()
      .mockResolvedValue({ columns, rows })
    await expect(
      queryPeopleData({
        client: { query },
        logger: { error: vi.fn() },
        scope: synthetic,
        sql: 'SELECT FirstName, LastName FROM people_data',
      }),
    ).resolves.toEqual({ ok: true, columns, rows, truncated: false })
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining(innerProjection(true)),
      }),
      expect.anything(),
    )
  })
})
