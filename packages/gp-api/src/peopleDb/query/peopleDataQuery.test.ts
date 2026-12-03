import { describe, expect, it, vi } from 'vitest'
import {
  PeopleDbxTimeoutError,
  requestAbortSignal,
  type PeopleDbxStatementClient,
} from '../databricks/peopleDbxStatement.client'
import {
  buildPeopleDataStatement,
  describePeopleData,
  PEOPLE_DATA_UNAVAILABLE,
  type PeopleDataScope,
  queryPeopleData,
  readUploadedContactCounts,
} from './peopleDataQuery'
import { readDistrictIssueSignals } from './districtIssueSignals'

const serve = {
  mode: 'serve',
  base: 'constituents',
  state: 'MO',
  districtType: 'City_Ward',
  districtName: 'EXAMPLE CITY WARD 3',
} as const satisfies PeopleDataScope
const win = { ...serve, mode: 'win', base: 'voters' } as const

const validSql = 'SELECT FirstName FROM people_data WHERE Age >= 30 LIMIT 1'

const row = (value: string) => [value]

type Query = PeopleDbxStatementClient['query']
const uploadScope = {
  ...serve,
  overlay: { organizationSlug: 'eo-synthetic', districtId: 'district-1' },
}
const reads = {
  query: (query: Query, signal?: AbortSignal) =>
    queryPeopleData({ client: { query }, scope: serve, signal, sql: validSql }),
  describe: (query: Query, signal?: AbortSignal) =>
    describePeopleData({ client: { query }, scope: serve, signal }),
  uploadCounts: (query: Query, signal?: AbortSignal) =>
    readUploadedContactCounts({
      client: { query },
      scope: uploadScope,
      signal,
    }),
  districtSignals: (query: Query, signal?: AbortSignal) =>
    readDistrictIssueSignals({ query }, win, signal),
}

describe.each(Object.entries(reads))('%s cancellation', (_, read) => {
  it('does not start a warehouse read if the caller has already aborted', async () => {
    const reason = new Error('synthetic caller abort')
    const query = vi.fn<Query>().mockRejectedValue(new Error('synthetic dbx'))

    await expect(read(query, AbortSignal.abort(reason))).rejects.toBe(reason)
    expect(query).not.toHaveBeenCalled()
  })

  it('throws the caller abort instead of a warehouse diagnostic', async () => {
    const caller = new AbortController()
    const reason = new Error('synthetic caller abort')
    const query = vi.fn<Query>().mockImplementation(async () => {
      caller.abort(reason)
      throw new Error('synthetic dbx')
    })

    await expect(read(query, caller.signal)).rejects.toBe(reason)
    expect(query).toHaveBeenCalledOnce()
  })

  it('throws an HTTP caller abort even when the warehouse resolves', async () => {
    const caller = new AbortController()
    const reason = new Error('synthetic HTTP abort')
    const query = vi.fn<Query>().mockImplementation(async () => {
      caller.abort(reason)
      return { columns: [], rows: [] }
    })

    await expect(
      requestAbortSignal.run(caller.signal, () => read(query)),
    ).rejects.toBe(reason)
    expect(query).toHaveBeenCalledOnce()
  })

  it('returns only generic unavailability for warehouse errors and deadlines', async () => {
    const query = vi
      .fn<Query>()
      .mockRejectedValueOnce(new Error('synthetic dbx'))
      .mockRejectedValueOnce(new PeopleDbxTimeoutError(30_000))
    const { signal } = new AbortController()

    await expect(read(query, signal)).resolves.toEqual(PEOPLE_DATA_UNAVAILABLE)
    await expect(read(query, signal)).resolves.toEqual(PEOPLE_DATA_UNAVAILABLE)
  })
})

describe('people data read policy', () => {
  it('projects and scopes the inner relation before the row-level SELECT', () => {
    const statement = buildPeopleDataStatement(validSql, serve)
    expect(statement.sql).toMatch(
      /^SELECT `FirstName` FROM \(SELECT .+ FROM .+\.gp_api_constituents AS scoped_people WHERE `State` = :p0 AND `City_Ward` = :p1\) AS people_data WHERE `Age` >= :p2 LIMIT :p3$/,
    )
    expect(statement.params.map(({ value }) => value)).toEqual([
      serve.state,
      serve.districtName,
      '30',
      '2',
    ])
    expect(statement.sql).not.toContain(serve.districtName)
    expect(statement.sql).not.toContain('COUNT(')
  })

  it('binds model literals even when they carry embedded quotes', () => {
    const statement = buildPeopleDataStatement(
      "SELECT FirstName FROM people_data WHERE LastName = 'O''Neil'",
      serve,
    )
    expect(statement.sql).toContain('WHERE `LastName` = :p2')
    expect(statement.params[2]?.value).toBe("O'Neil")
  })

  it('allows optional counts over product-visible groups', () => {
    const statement = buildPeopleDataStatement(
      'SELECT Age, COUNT(*) FROM people_data GROUP BY Age ORDER BY people_count DESC',
      serve,
    )
    expect(statement.columns).toEqual(['Age', 'people_count'])
    expect(statement.sql).toContain(
      'GROUP BY `Age` ORDER BY `people_count` DESC',
    )
  })

  it.each([
    'SELECT * FROM people_data',
    'SELECT Age FROM people_data; SELECT Age FROM people_data',
    'SELECT Age INTO test FROM people_data',
    'SELECT Age FROM other.people_data',
    "SELECT * FROM read_files('example')",
    'SELECT Age FROM people_data JOIN another ON 1 = 1',
    'SELECT Age FROM people_data WHERE Age = (SELECT Age FROM people_data)',
    'SELECT Age FROM people_data UNION SELECT Age FROM people_data',
    'WITH x AS (SELECT Age FROM people_data) SELECT Age FROM people_data',
    'SELECT current_user() FROM people_data',
    'SELECT Age FROM people_data ORDER BY City_Ward',
    'SELECT Age FROM people_data WHERE City_Ward IS NOT NULL',
    "SELECT Age FROM people_data WHERE Parties_Description = 'Unknown'",
    'SELECT hs_tax_cuts_support FROM people_data',
    'SELECT COUNT(hs_tax_cuts_support) FROM people_data',
    'SELECT Age FROM people_data LIMIT 1 OFFSET 1',
  ])('refuses unsupported SELECT: %s', async (sql) => {
    const query = vi.fn()
    await expect(
      queryPeopleData({ client: { query }, scope: serve, sql }),
    ).resolves.toEqual({ ok: false, reason: 'unsupported_select' })
    expect(query).not.toHaveBeenCalled()
  })

  it('permits Win party data without permitting a Win constituent mart', () => {
    expect(
      buildPeopleDataStatement(
        'SELECT Parties_Description FROM people_data',
        win,
      ).sql,
    ).toContain('.gp_api_voters')
    expect(() =>
      buildPeopleDataStatement(validSql, { ...serve, mode: 'win' }),
    ).toThrow()
  })

  it('refuses missing district values but accepts a resolved statewide district', () => {
    expect(() =>
      buildPeopleDataStatement(validSql, { ...serve, districtName: '' }),
    ).toThrow()
    expect(() =>
      buildPeopleDataStatement(validSql, { ...serve, districtType: '' }),
    ).toThrow()
    expect(() =>
      buildPeopleDataStatement(validSql, { ...serve, districtType: 'State' }),
    ).toThrow()
    expect(
      buildPeopleDataStatement(validSql, {
        ...serve,
        districtType: 'State',
        districtName: serve.state,
      }).params[1]?.value,
    ).toBe(serve.state)
  })

  it('has a warehouse cap, truncates at the requested limit and redacts failures', async () => {
    const query = vi.fn().mockResolvedValue({
      columns: ['FirstName'],
      rows: [row('Example'), row('Extra')],
    })
    await expect(
      queryPeopleData({ client: { query }, scope: serve, sql: validSql }),
    ).resolves.toEqual({
      ok: true,
      columns: ['FirstName'],
      rows: [row('Example')],
      truncated: true,
    })
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('LIMIT :p3'),
      }),
      { agentRead: true, rowLimit: 2, signal: undefined },
    )
    query.mockRejectedValueOnce(new Error('provider debug text'))
    await expect(
      queryPeopleData({ client: { query }, scope: serve, sql: validSql }),
    ).resolves.toEqual(PEOPLE_DATA_UNAVAILABLE)
  })

  it('keeps the Serve upload join scoped and only exposes counts', async () => {
    const scope = uploadScope
    const statement = buildPeopleDataStatement(validSql, scope)
    expect(statement.sql).toContain('FULL OUTER JOIN')
    expect(statement.sql).not.toContain(scope.overlay.organizationSlug)
    expect(statement.params).toContainEqual(
      expect.objectContaining({
        value: scope.overlay.organizationSlug,
      }),
    )
    expect(() =>
      buildPeopleDataStatement(
        'SELECT FirstName FROM people_data WHERE Email IS NOT NULL',
        scope,
      ),
    ).toThrow()
    const query = vi
      .fn()
      .mockResolvedValue({ columns: [], rows: [['44', '31']] })
    await expect(
      readUploadedContactCounts({ client: { query }, scope }),
    ).resolves.toEqual({ ok: true, uploadedContacts: 44, withEmail: 31 })
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('COUNT_IF(`OnUploadedList`)'),
        params: expect.arrayContaining([
          expect.objectContaining({ value: scope.overlay.organizationSlug }),
          expect.objectContaining({ value: scope.districtName }),
        ]),
      }),
      expect.objectContaining({ rowLimit: 1, agentRead: true }),
    )
    await expect(
      readUploadedContactCounts({ client: { query }, scope: serve }),
    ).resolves.toEqual(PEOPLE_DATA_UNAVAILABLE)
    expect(query).toHaveBeenCalledOnce()
  })

  it('does not return a half-suppressed threshold pair', async () => {
    const query = vi
      .fn()
      .mockImplementation(async ({ sql }: { sql: string }) => {
        const topics = (sql.match(/AVG\(/g) ?? []).length
        return {
          columns: [],
          rows: [
            [
              '100',
              ...Array.from({ length: topics }, (_, i) =>
                i === 0 ? ['63', '100', '55', '15'] : [null, '0', '0', '0'],
              ).flat(),
            ],
          ],
        }
      })
    await expect(
      readDistrictIssueSignals({ query }, win),
    ).resolves.toMatchObject({
      ok: true,
      topics: [expect.objectContaining({ atLeast50: null, atLeast70: null })],
    })
  })

  it('queries only allowed mart metadata and does not signal a data read', async () => {
    const { sql } = buildPeopleDataStatement(validSql, serve)
    const projection = sql.match(/FROM \(SELECT (.+) FROM /)?.[1] ?? ''
    const names = projection.replaceAll('`', '').split(', ')
    const query = vi.fn().mockResolvedValue({
      columns: [],
      rows: [
        ...names.map((name) => [name, 'STRING', 'A dbt description']),
        ['internal', 'STRING', 'Do not show'],
      ],
    })
    const result = await describePeopleData({ client: { query }, scope: serve })
    expect(result).toEqual({
      relation: 'people_data',
      columns: names.map((name) => ({
        name,
        type: 'STRING',
        description: 'A dbt description',
      })),
    })
    expect(result).not.toHaveProperty('ok')
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining('information_schema.columns'),
        params: expect.arrayContaining([
          { name: 'p1', type: 'STRING', value: 'gp_api_constituents' },
        ]),
      }),
      { agentRead: true, rowLimit: names.length, signal: undefined },
    )
    expect(JSON.stringify(query.mock.calls)).not.toContain('City_Ward')
  })
})
