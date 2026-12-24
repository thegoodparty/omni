import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import {
  aggregatesSchema,
  listPeopleSchema,
  overlapCountSchema,
  samplePeopleSchema,
} from '../schemas/people.schema'
import { filtersSchema, type FilterData } from '../schemas/filters.schema'
import { DatabricksVoterService } from './databricksVoter.service'
import { buildVoterSelectSql } from '../voter.select'
import type { DbxDistrict } from './databricksVoterSql.util'
import { buildRecommendedListCountsSql } from './databricksRecommendedListsSql.util'
import {
  PeopleDbxClientAbortedError,
  PeopleDbxStatementClient,
  PeopleDbxStatementTooLargeError,
  PeopleDbxTimeoutError,
  PeopleDbxUnavailableError,
  requestAbortSignal,
} from './peopleDbxStatement.client'

const DISTRICT_ID = '635757db-1111-4111-8111-111111111111'
const STATE_DISTRICT_ID = 'aaaaaaaa-1111-4111-8111-111111111111'

describe('DatabricksVoterService', () => {
  let query: ReturnType<typeof vi.fn>
  let findDistrictById: ReturnType<typeof vi.fn>
  let logger: {
    warn: ReturnType<typeof vi.fn>
    error: ReturnType<typeof vi.fn>
  }
  let service: DatabricksVoterService

  // The district comes from Postgres now, so queueing one is not a warehouse
  // query -- which is the point: `query` call counts below no longer include it.
  const stubDistrict = (type: string, name: string, id = DISTRICT_ID) =>
    findDistrictById.mockResolvedValueOnce({ id, type, name, state: 'CA' })

  const stubClient = (): PeopleDbxStatementClient =>
    ({ query }) as unknown as PeopleDbxStatementClient

  beforeEach(() => {
    query = vi.fn()
    findDistrictById = vi.fn()
    logger = { warn: vi.fn(), error: vi.fn() }
    service = new DatabricksVoterService(
      {
        setContext: vi.fn(),
        info: vi.fn(),
        warn: logger.warn,
        error: logger.error,
        debug: vi.fn(),
      } as never,
      stubClient(),
      { findDistrictById } as never,
    )
  })

  describe('resolveDistrict', () => {
    it('scopes a normal district on its L2 column, not the junction', async () => {
      stubDistrict('US_Congressional_District', '29')

      const district = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
      })

      expect(district.districtType).toBe('US_Congressional_District')
      expect(district.districtName).toBe('29')
      expect(district.useVoterOnlyPath).toBe(false)
      // Resolution costs no warehouse query at all now: the district comes from
      // election-api and the type is validated by shape, not by a lookup.
      expect(query).not.toHaveBeenCalled()
    })

    it('takes the voter-only path for a State district named for its state', async () => {
      stubDistrict('State', 'CA', STATE_DISTRICT_ID)

      const district = await service.resolveDistrict(STATE_DISTRICT_ID, {
        base: 'voters',
      })

      expect(district.useVoterOnlyPath).toBe(true)
      // Nothing is interpolated on this path, so there is no column to check --
      // and the district itself no longer costs a warehouse query either.
      expect(query).not.toHaveBeenCalled()
    })

    it('keeps the district predicate for a State district named otherwise', async () => {
      stubDistrict('State', 'Statewide')

      const district = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
      })

      expect(district.useVoterOnlyPath).toBe(false)
    })

    it('surfaces a missing district from the Postgres lookup', async () => {
      findDistrictById.mockRejectedValueOnce(
        new NotFoundException(`District not found for id=${DISTRICT_ID}`),
      )

      await expect(
        service.resolveDistrict(DISTRICT_ID, { base: 'voters' }),
      ).rejects.toThrow(NotFoundException)
      expect(query).not.toHaveBeenCalled()
    })

    it('attaches the table for the dataset it was asked for', async () => {
      stubDistrict('US_Congressional_District', '29')

      const district = await service.resolveDistrict(DISTRICT_ID, {
        base: 'constituents',
      })

      expect(district.dataset).toEqual({ base: 'constituents' })
      expect(district.table).toBe(
        'goodparty_data_catalog.mart_gp_api.gp_api_constituents',
      )
    })

    // The cache is per process and districts are shared across orgs, so a
    // cached district must never carry the previous caller's table.
    it('never hands one dataset the cached table of another', async () => {
      stubDistrict('US_Congressional_District', '29')

      const constituents = await service.resolveDistrict(DISTRICT_ID, {
        base: 'constituents',
      })
      const voters = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
      })

      expect(findDistrictById).toHaveBeenCalledTimes(1)
      expect(constituents.table).toBe(
        'goodparty_data_catalog.mart_gp_api.gp_api_constituents',
      )
      expect(voters.table).toBe(
        'goodparty_data_catalog.mart_gp_api.gp_api_voters',
      )
    })

    it('never hands one org the cached overlay join of another', async () => {
      stubDistrict('US_Congressional_District', '29')

      const orgA = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
        overlayOrgSlug: 'eo-a',
        overlayDistrictId: DISTRICT_ID,
        overlayUploads: true,
      })
      const orgB = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
        overlayOrgSlug: 'eo-b',
        overlayUploads: true,
      })
      const plain = await service.resolveDistrict(DISTRICT_ID, {
        base: 'voters',
      })

      expect(findDistrictById).toHaveBeenCalledTimes(1)
      expect(orgA.table).toContain("matches.organization_slug = 'eo-a'")
      expect(orgB.table).toContain("matches.organization_slug = 'eo-b'")
      expect(orgB.table).toContain(') m WHERE NOT m.is_new)')
      expect(orgB.table).not.toContain('eo-a')
      expect(plain.table).toBe(
        'goodparty_data_catalog.mart_gp_api.gp_api_voters',
      )
    })

    it('resolves a district once and reuses it', async () => {
      stubDistrict('US_Congressional_District', '29')

      await service.resolveDistrict(DISTRICT_ID, { base: 'voters' })
      await service.resolveDistrict(DISTRICT_ID, { base: 'voters' })

      expect(query).not.toHaveBeenCalled()
      expect(findDistrictById).toHaveBeenCalledTimes(1)
    })

    // `type` is spliced in as an identifier, so anything that could change the
    // shape of the statement is refused before it gets there.
    it('refuses a district type that is not a bare identifier', async () => {
      stubDistrict('Ward"; DROP TABLE voters --', '29')

      await expect(
        service.resolveDistrict(DISTRICT_ID, { base: 'voters' }),
      ).rejects.toThrow(InternalServerErrorException)
    })
  })

  describe('getAggregates', () => {
    beforeEach(() => {
      stubDistrict('US_Congressional_District', '29')
    })

    it('coerces the string row the API returns into numbers', async () => {
      query.mockResolvedValueOnce({
        columns: ['count', 'avgAge', 'avgIncome'],
        rows: [['398619', '47.5', '82000.25']],
      })

      const result = await service.getAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        { base: 'voters' },
      )

      expect(result).toEqual({
        count: 398619,
        avgAge: 47.5,
        avgIncome: 82000.25,
      })
    })

    it('keeps a null average null rather than folding it to zero', async () => {
      query.mockResolvedValueOnce({
        columns: ['count', 'avgAge', 'avgIncome'],
        rows: [['0', null, null]],
      })

      const result = await service.getAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        { base: 'voters' },
      )

      expect(result).toEqual({ count: 0, avgAge: null, avgIncome: null })
    })

    it('translates a statement timeout into a 504, not a 500', async () => {
      query.mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))

      await expect(
        service.getAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        ),
      ).rejects.toThrow(GatewayTimeoutException)
    })

    // The match runs under the resident's own budget, and anything here that
    // is not a 504/502 is not the retryable answer it turns into `unavailable`.
    // `on_wait_timeout: 'CANCEL'` surfaces as this timeout, so the import
    // match and the resident's read of it both stay on the path they already
    // handle rather than landing on a 500.
    it('translates the warehouse cancelling a submit into a 504', async () => {
      query.mockRejectedValueOnce(new PeopleDbxTimeoutError(10_000))

      const cancelled = await service
        .matchContactUploadRows(DISTRICT_ID, { base: 'voters' }, [
          {
            rowIndex: 0,
            firstKey: 'jane',
            firstAliases: ['jane'],
            lastKey: 'doe',
            cell: null,
            landline: null,
            house: '1',
            streetKey: 'main',
            zip: '90210',
          },
        ])
        .catch((err: GatewayTimeoutException) => err.getResponse())

      expect(cancelled).toMatchObject({
        errorCode: 'VOTER_QUERY_TIMEOUT',
      })
    })

    // There is no fallback store, so an unreachable warehouse has to surface as
    // a diagnosable 502 — and critically NOT as an empty result, which the
    // product reads as "this office has no constituent data".
    it('translates an unreachable warehouse into a 502, not a 500', async () => {
      query.mockRejectedValueOnce(
        new PeopleDbxUnavailableError('GET /statements returned 401: expired'),
      )

      await expect(
        service.getAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        ),
      ).rejects.toThrow(BadGatewayException)
    })

    it('turns an exhausted DNS failure into a coded 502, not a 500', async () => {
      vi.stubEnv('PEOPLE_DATABRICKS_WAREHOUSE_ID', 'wh1')
      vi.stubEnv('PEOPLE_DATABRICKS_API_KEY', 'pat-token')
      const fetchMock = vi.fn().mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(
            new Error('getaddrinfo EAI_AGAIN warehouse.example'),
            { code: 'EAI_AGAIN' },
          ),
        }),
      )
      vi.stubGlobal('fetch', fetchMock)
      vi.useFakeTimers()
      try {
        const client = new PeopleDbxStatementClient({
          setContext: vi.fn(),
          info: vi.fn(),
          warn: logger.warn,
          error: logger.error,
          debug: vi.fn(),
        } as never)
        const realService = new DatabricksVoterService(
          {
            setContext: vi.fn(),
            info: vi.fn(),
            warn: logger.warn,
            error: logger.error,
            debug: vi.fn(),
          } as never,
          client,
          { findDistrictById } as never,
        )
        const pending = realService.getAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        )
        void pending.catch(() => undefined)
        await vi.runAllTimersAsync()
        const failure = await pending.catch((caught: unknown) => caught)

        expect(failure).toBeInstanceOf(BadGatewayException)
        expect((failure as BadGatewayException).getResponse()).toMatchObject({
          errorCode: 'VOTER_DATA_UNREACHABLE',
        })
        expect(fetchMock).toHaveBeenCalledTimes(3)
      } finally {
        vi.useRealTimers()
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
      }
    })

    // The status says "5xx, wait a bit"; only the code says "this particular
    // 5xx explains itself". Clients drop 5xx messages by default because most
    // of them are written for a log — Geoapify answers 502 with "Route
    // optimization returned an unidentifiable stop" — so without the code the
    // two sentences above reach nobody.
    it('codes both read failures so a client can show their message', async () => {
      query.mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))
      const timeout = await service
        .getAggregates(aggregatesSchema.parse({ districtId: DISTRICT_ID }), {
          base: 'voters',
        })
        .catch((err: GatewayTimeoutException) => err.getResponse())
      expect(timeout).toMatchObject({
        errorCode: 'VOTER_QUERY_TIMEOUT',
        message: expect.stringContaining('Narrow the audience'),
      })

      query.mockRejectedValueOnce(
        new PeopleDbxUnavailableError('GET /statements returned 401: expired'),
      )
      const unreachable = await service
        .getAggregates(aggregatesSchema.parse({ districtId: DISTRICT_ID }), {
          base: 'voters',
        })
        .catch((err: BadGatewayException) => err.getResponse())
      expect(unreachable).toMatchObject({
        errorCode: 'VOTER_DATA_UNREACHABLE',
        message: expect.stringContaining('not an empty district'),
      })
    })

    it('translates an oversized selection into a 400', async () => {
      query.mockRejectedValueOnce(new PeopleDbxStatementTooLargeError(20e6))

      await expect(
        service.getAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        ),
      ).rejects.toThrow(BadRequestException)
    })

    it('lets any other query failure propagate', async () => {
      query.mockRejectedValueOnce(new Error('TABLE_OR_VIEW_NOT_FOUND'))

      await expect(
        service.getAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        ),
      ).rejects.toThrow('TABLE_OR_VIEW_NOT_FOUND')
    })
  })

  describe('getListDetailAggregates', () => {
    beforeEach(() => {
      stubDistrict('US_Congressional_District', '29')
    })

    // One statement, seven columns — the whole list-detail payload the five
    // separate aggregates calls used to assemble.
    it('reads every channel off the single row, in one statement', async () => {
      query.mockResolvedValueOnce({
        columns: [
          'count',
          'avgAge',
          'avgIncome',
          'sms',
          'robocall',
          'phoneBanking',
          'doorKnocking',
          'email',
        ],
        rows: [['999', '47.5', '82000.25', '777', '222', '555', '111', '333']],
      })

      const result = await service.getListDetailAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        { base: 'voters' },
      )

      expect(query).toHaveBeenCalledOnce()
      expect(result).toEqual({
        count: 999,
        avgAge: 47.5,
        avgIncome: 82000.25,
        sms: 777,
        robocall: 222,
        phoneBanking: 555,
        doorKnocking: 111,
        email: 333,
      })
    })

    it('keeps a null average null while the channel counts stay zero', async () => {
      query.mockResolvedValueOnce({
        columns: [
          'count',
          'avgAge',
          'avgIncome',
          'sms',
          'robocall',
          'phoneBanking',
          'doorKnocking',
          'email',
        ],
        rows: [['0', null, null, '0', '0', '0', '0', '0']],
      })

      const result = await service.getListDetailAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        { base: 'voters' },
      )

      expect(result).toEqual({
        count: 0,
        avgAge: null,
        avgIncome: null,
        sms: 0,
        robocall: 0,
        phoneBanking: 0,
        doorKnocking: 0,
        email: 0,
      })
    })

    it('reads the new contacts among them when counted over the overlay', async () => {
      query.mockResolvedValueOnce({
        columns: [],
        rows: [
          [
            '900',
            '47.5',
            '82000.25',
            '700',
            '200',
            '500',
            '100',
            '30',
            '14',
            '9',
            '1',
            '10',
            '0',
            '12',
          ],
        ],
      })

      const result = await service.getListDetailAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        {
          base: 'voters',
          overlayOrgSlug: 'campaign-1',
          overlayDistrictId: DISTRICT_ID,
          overlayUploads: true,
        },
        { countNewContacts: true },
      )

      expect(query.mock.calls[0]?.[0].sql).toContain(
        'COUNT_IF(coalesce(v.`ContactIsNew`, false)) AS new_count',
      )
      expect(result).toEqual({
        count: 900,
        avgAge: 47.5,
        avgIncome: 82000.25,
        sms: 700,
        robocall: 200,
        phoneBanking: 500,
        doorKnocking: 100,
        email: 30,
        newContacts: {
          count: 14,
          sms: 9,
          robocall: 1,
          phoneBanking: 10,
          doorKnocking: 0,
          email: 12,
        },
      })
    })

    it('counts no new contacts without the overlay', async () => {
      query.mockResolvedValueOnce({
        columns: [],
        rows: [['999', null, null, '7', '2', '5', '1', '0']],
      })

      const result = await service.getListDetailAggregates(
        aggregatesSchema.parse({ districtId: DISTRICT_ID }),
        { base: 'voters' },
        { countNewContacts: true },
      )

      expect(query.mock.calls[0]?.[0].sql).not.toContain('new_count')
      expect(result).not.toHaveProperty('newContacts')
    })

    // All-or-nothing now: there is no per-channel settling left to degrade to,
    // so a warehouse outage has to surface as a 502 rather than zeroed tiles,
    // which the product would read as "this office has nobody to reach".
    it('translates an unreachable warehouse into a 502, not zeroed tiles', async () => {
      query.mockRejectedValueOnce(
        new PeopleDbxUnavailableError('GET /statements returned 401: expired'),
      )

      await expect(
        service.getListDetailAggregates(
          aggregatesSchema.parse({ districtId: DISTRICT_ID }),
          { base: 'voters' },
        ),
      ).rejects.toThrow(BadGatewayException)
    })
  })

  describe('getOverlapCount', () => {
    it('returns the counted overlap', async () => {
      stubDistrict('US_Congressional_District', '29')
      query.mockResolvedValueOnce({
        columns: ['overlap_count'],
        rows: [['1234']],
      })

      const result = await service.getOverlapCount(
        overlapCountSchema.parse({
          districtId: DISTRICT_ID,
          savedFilterSets: [{ hasCellPhone: true }],
        }),
        { base: 'voters' },
      )

      expect(result).toEqual({ count: 1234 })
    })
  })

  describe('findPeople', () => {
    const personRow = (id: string): Array<string | null> => [
      id,
      'lal-1',
      'CA',
      'Jane',
      null,
      'Doe',
      null,
      ...Array.from({ length: 30 }, () => null),
      '47',
      null,
      null,
    ]

    beforeEach(() => {
      stubDistrict('US_Congressional_District', '29')
    })

    it('runs the count and the page as separate queries', async () => {
      query
        .mockResolvedValueOnce({ columns: ['voter_count'], rows: [['120']] })
        .mockResolvedValueOnce({
          columns: [],
          rows: [personRow('11111111-1111-4111-8111-111111111111')],
        })

      const result = await service.findPeople(
        listPeopleSchema.parse({ districtId: DISTRICT_ID, resultsPerPage: 50 }),
        { base: 'voters' },
      )

      expect(result.pagination).toEqual({
        totalResults: 120,
        currentPage: 1,
        pageSize: 50,
        totalPages: 3,
        hasNextPage: true,
        hasPreviousPage: false,
      })
      expect(result.people).toHaveLength(1)
    })

    it('skips the count query when the caller does not need it', async () => {
      query.mockResolvedValueOnce({ columns: [], rows: [] })

      const result = await service.findPeople(
        listPeopleSchema.parse({ districtId: DISTRICT_ID, skipCount: true }),
        { base: 'voters' },
      )

      expect(result.pagination.totalResults).toBe(0)
      // The page alone. The district is resolved off-warehouse and there is no
      // column probe any more, so the page is the only statement.
      expect(query).toHaveBeenCalledTimes(1)
    })

    it('reports the page it actually fetched', async () => {
      query
        .mockResolvedValueOnce({ columns: ['voter_count'], rows: [['10']] })
        .mockResolvedValueOnce({ columns: [], rows: [] })

      const result = await service.findPeople(
        listPeopleSchema.parse({
          districtId: DISTRICT_ID,
          page: 9,
          resultsPerPage: 50,
        }),
        { base: 'voters' },
      )

      expect(result.pagination.currentPage).toBe(9)
      expect(result.pagination.totalPages).toBe(1)
      expect(result.people).toEqual([])
    })
  })

  describe('findStats', () => {
    beforeEach(() => {
      stubDistrict('US_Congressional_District', '29')
    })

    // Resolve then aggregate: unlike a keyed read this scopes the voter rows,
    // so it is one district lookup (not a warehouse query) plus the voter scan
    // and the census lookup, run concurrently via Promise.all.
    it('returns null when no voters are in scope', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '0', '0']],
        })
        .mockResolvedValueOnce({ columns: [], rows: [['750000']] })

      expect(
        await service.findStats(DISTRICT_ID, { base: 'voters' }),
      ).toBeNull()
      expect(query).toHaveBeenCalledTimes(2)
    })

    it('aggregates the five dimensions from the voter rows', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [
            ['TOTAL', 'all', '100', '40'],
            ['age', '18-25', '100', null],
            ['estimatedIncomeRange', '250k+', '60', null],
          ],
        })
        .mockResolvedValueOnce({ columns: [], rows: [['750000.4']] })

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats?.totalConstituents).toBe(100)
      expect(stats?.totalConstituentsWithCellPhone).toBe(40)
      expect(stats?.buckets.age).toEqual([
        { label: '18-25', count: 100, percent: 100 },
      ])
      expect(stats?.buckets.estimatedIncomeRange).toEqual([
        { label: '250k+', count: 60, percent: 60 },
      ])
    })

    // The block allocation that produces district_population conserves mass
    // exactly rather than whole persons per block, so the mart column is
    // fractional and has to be rounded at this boundary.
    it('rounds a present census row into districtPopulation', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '100', '40']],
        })
        .mockResolvedValueOnce({ columns: [], rows: [['123456.7']] })

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats?.districtPopulation).toBe(123457)
    })

    // Coverage is deliberately incomplete (~75% of districts have a row), and
    // this must stay indistinguishable from any other stats read: a missing
    // census row is a normal state, not the VOTER_DATA_UNAVAILABLE failure
    // mode that a district with zero voters produces.
    it('maps a missing census row to null, not to VOTER_DATA_UNAVAILABLE', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '100', '40']],
        })
        .mockResolvedValueOnce({ columns: [], rows: [] })

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats).not.toBeNull()
      expect(stats?.totalConstituents).toBe(100)
      expect(stats?.districtPopulation).toBeNull()
    })

    // The mart has never shipped a NULL district_population (checked live:
    // 0 of 109,514 rows), but the ==null check is what makes a present row
    // with a SQL NULL value collapse into the same state as an absent row --
    // pin that branch directly rather than only the absent-row case above.
    it('maps a present row whose value is SQL NULL to null', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '100', '40']],
        })
        .mockResolvedValueOnce({ columns: [], rows: [[null]] })

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats?.districtPopulation).toBeNull()
    })

    // The census read is decorative next to the voter scan: a Databricks
    // failure on it (permission blip, timeout, transient error) must not
    // fail the whole findStats call the contacts card and polls sampling
    // depend on. It has to fold into the same null-population state a
    // missing row produces, with the failure still visible in the log.
    it('isolates a census-query failure instead of rejecting the whole read', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '100', '40']],
        })
        .mockRejectedValueOnce(new Error('census warehouse timeout'))

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats).not.toBeNull()
      expect(stats?.totalConstituents).toBe(100)
      expect(stats?.districtPopulation).toBeNull()
    })

    // The request SUCCEEDS, so nothing about it may log at error -- an
    // error-level line on a 200 is an alerting hazard, and Loki read volume
    // is what we pay for. `PeopleDbxUnavailableError` specifically, because
    // that is the class the shared `run()` wrapper logs at error and
    // translates into a 502; the census read must not go through it.
    it('logs a census failure at warn only, naming the census statement', async () => {
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '100', '40']],
        })
        .mockRejectedValueOnce(
          new PeopleDbxUnavailableError('other side closed'),
        )

      const stats = await service.findStats(DISTRICT_ID, { base: 'voters' })

      expect(stats?.districtPopulation).toBeNull()
      expect(logger.error).not.toHaveBeenCalled()
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ districtId: DISTRICT_ID }),
        expect.stringContaining('census'),
      )
    })

    // The voter scan is the opposite contract: it stays exactly as loud as
    // it was. A warehouse failure there is a real 502, so it must still log
    // at error and propagate rather than degrading to a null population.
    it('leaves a voter-scan failure loud and propagating', async () => {
      query
        .mockRejectedValueOnce(
          new PeopleDbxUnavailableError('other side closed'),
        )
        .mockResolvedValueOnce({ columns: [], rows: [] })

      await expect(
        service.findStats(DISTRICT_ID, { base: 'voters' }),
      ).rejects.toThrow(BadGatewayException)
      expect(logger.error).toHaveBeenCalled()
    })
  })

  describe('samplePeople', () => {
    const personRow = (id: string): Array<string | null> => [
      id,
      'lal-1',
      'CA',
      'Jane',
      null,
      'Doe',
      null,
      ...Array.from({ length: 30 }, () => null),
      '47',
      null,
      null,
    ]

    // findStats now issues two queries (the voter scan and the census
    // lookup) instead of one; samplePeople only ever reads
    // totalConstituents/totalConstituentsWithCellPhone off the result, so it
    // must keep working unchanged behind that.
    it('still resolves through findStats with the added census query', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [['TOTAL', 'all', '1000', '800']],
        })
        .mockResolvedValueOnce({ columns: [], rows: [['750000']] })
        .mockResolvedValueOnce({
          columns: [],
          rows: [personRow('11111111-1111-4111-8111-111111111111')],
        })

      const people = await service.samplePeople(
        samplePeopleSchema.parse({ districtId: DISTRICT_ID, size: 1 }),
        { base: 'voters' },
      )

      expect(people).toHaveLength(1)
      expect(query).toHaveBeenCalledTimes(3)
    })

    const sampleWithin = (seedKey?: string) =>
      samplePeopleSchema.parse({
        districtId: DISTRICT_ID,
        size: 2,
        filters: { hasCellPhone: true, homeowner: { in: ['No'] } },
        ...(seedKey && { seedKey }),
      })

    it('sizes a draw within an audience by counting that audience', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['60']] })
        .mockResolvedValueOnce({
          columns: [],
          rows: [
            personRow('11111111-1111-4111-8111-111111111111'),
            personRow('22222222-2222-4222-8222-222222222222'),
          ],
        })

      const people = await service.samplePeople(sampleWithin('proposal-1'), {
        base: 'voters',
      })

      expect(people).toHaveLength(2)
      // No district stats: the count is the audience's, not the district's.
      expect(query).toHaveBeenCalledTimes(2)
      const [countSql = '', drawSql = ''] = query.mock.calls.map(
        ([statement]) => (statement as { sql: string }).sql,
      )
      expect(countSql).toContain('COUNT(*)')
      expect(countSql).toContain('Homeowner_Probability_Model')
      expect(drawSql).toContain('Homeowner_Probability_Model')
      expect(drawSql).toContain('pmod(xxhash64')
      // An audience carries its own reachability; nothing is forced on top.
      expect(
        drawSql.match(/VoterTelephones_CellPhoneFormatted` IS NOT NULL/g),
      ).toHaveLength(1)
    })

    const twoPeople = {
      columns: [],
      rows: [
        personRow('11111111-1111-4111-8111-111111111111'),
        personRow('22222222-2222-4222-8222-222222222222'),
      ],
    }
    const onePerson = { columns: [], rows: twoPeople.rows.slice(0, 1) }
    const drawCalls = () =>
      query.mock.calls.slice(1).map(
        ([statement]) =>
          statement as {
            sql: string
            params: { name: string; value: string | null; type: string }[]
          },
      )
    const intParams = (draw: {
      params: { value: string | null; type: string }[]
    }) =>
      draw.params.filter((param) => param.type === 'INT').map((p) => p.value)

    it('takes the same draw again for the same seed key', async () => {
      const seedOf = async (seedKey: string) => {
        stubDistrict('US_Congressional_District', '29')
        query
          .mockResolvedValueOnce({ columns: [], rows: [['60']] })
          .mockResolvedValueOnce(twoPeople)
        await service.samplePeople(sampleWithin(seedKey), { base: 'voters' })
        const draw = query.mock.calls.at(-1)?.[0] as {
          params: { value: string | null; type: string }[]
        }
        return draw.params.filter((param) => param.type === 'INT')[0]?.value
      }

      const first = await seedOf('proposal-1')
      expect(await seedOf('proposal-1')).toBe(first)
      expect(await seedOf('proposal-2')).not.toBe(first)
    })

    it('orders the slice by the seed it was cut with', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['60']] })
        .mockResolvedValueOnce(twoPeople)

      await service.samplePeople(sampleWithin('proposal-1'), { base: 'voters' })

      const [draw] = drawCalls()
      const [seed, divisor, size] = intParams(draw!)
      expect(divisor).toBe('10')
      expect(size).toBe('2')
      const seedParam = draw!.params.find((param) => param.value === seed)
      expect(draw!.sql).toContain(
        `ORDER BY xxhash64(v.\`id\`, :${seedParam!.name}), v.\`id\``,
      )
    })

    it('orders a weighted draw by its weights, inside the same slice', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['60']] })
        .mockResolvedValueOnce(twoPeople)

      await service.samplePeople(
        samplePeopleSchema.parse({
          ...sampleWithin('proposal-1'),
          weights: {
            age: { '65plus': 2 },
            gender: {},
            tract: {},
            race: {},
            minWeight: 0.5,
            maxWeight: 2,
          },
        }),
        { base: 'voters' },
      )

      const [draw] = drawCalls()
      expect(intParams(draw!)[1]).toBe('10')
      expect(draw!.sql).toContain('ORDER BY -ln((pmod(xxhash64(v.`id`')
      expect(draw!.sql).toContain("THEN '65plus'")
    })

    it('orders the whole pool when it is too small to slice', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['10']] })
        .mockResolvedValueOnce(twoPeople)

      const people = await service.samplePeople(sampleWithin('proposal-1'), {
        base: 'voters',
      })

      expect(people).toHaveLength(2)
      const [draw] = drawCalls()
      expect(draw!.sql).not.toContain('pmod')
      expect(draw!.sql).toContain('ORDER BY xxhash64')
    })

    it('widens a slice that came back short instead of returning it', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['60']] })
        .mockResolvedValueOnce(onePerson)
        .mockResolvedValueOnce(twoPeople)

      const people = await service.samplePeople(sampleWithin('proposal-1'), {
        base: 'voters',
      })

      expect(people).toHaveLength(2)
      const draws = drawCalls()
      expect(draws).toHaveLength(2)
      expect(intParams(draws[0]!)[1]).toBe('10')
      expect(intParams(draws[1]!)[1]).toBe('5')
      expect(intParams(draws[1]!)[0]).toBe(intParams(draws[0]!)[0])
    })

    it('falls back to the whole pool, then refuses a short sample', async () => {
      stubDistrict('US_Congressional_District', '29')
      query
        .mockResolvedValueOnce({ columns: [], rows: [['60']] })
        .mockResolvedValue(onePerson)

      await expect(
        service.samplePeople(sampleWithin('proposal-1'), { base: 'voters' }),
      ).rejects.toThrow('Not enough non-excluded constituents 1')

      const draws = drawCalls()
      expect(draws).toHaveLength(3)
      expect(draws[1]!.sql).toContain('pmod')
      expect(draws[2]!.sql).not.toContain('pmod')
    })

    it('still refuses an audience smaller than the draw', async () => {
      stubDistrict('US_Congressional_District', '29')
      query.mockResolvedValueOnce({ columns: [], rows: [['1']] })

      await expect(
        service.samplePeople(sampleWithin('proposal-1'), { base: 'voters' }),
      ).rejects.toThrow('Not enough non-excluded constituents 1')
    })
  })

  describe('findPerson', () => {
    beforeEach(() => {
      stubDistrict('US_Congressional_District', '29')
    })

    it('returns the person when the id is inside the district', async () => {
      query.mockResolvedValueOnce({
        columns: [],
        rows: [['voter-1', 'CA']],
      })

      const person = await service.findPerson('voter-1', DISTRICT_ID, {
        base: 'voters',
      })

      expect(person.id).toBe('voter-1')
    })

    // buildPersonSql trails the named columns with L2's early/absentee flag.
    it('marks the person voted when L2 reports an early or absentee vote', async () => {
      const { columnNames } = buildVoterSelectSql()
      const row: Array<string | null> = columnNames.map(() => null)
      row[0] = 'voter-1'
      query.mockResolvedValueOnce({ columns: [], rows: [[...row, 'true']] })

      const person = await service.findPerson('voter-1', DISTRICT_ID, {
        base: 'voters',
      })

      expect(person.voted).toBe(true)
    })

    it('leaves voted off when L2 has not reported the person', async () => {
      const { columnNames } = buildVoterSelectSql()
      const row: Array<string | null> = columnNames.map(() => null)
      row[0] = 'voter-1'
      query.mockResolvedValueOnce({ columns: [], rows: [[...row, 'false']] })

      const person = await service.findPerson('voter-1', DISTRICT_ID, {
        base: 'voters',
      })

      expect(person).not.toHaveProperty('voted')
    })

    it.each([
      ['true', 'Yes'],
      ['false', 'No'],
      [null, null],
    ])(
      'reads registeredVoter %s from the projected column as %s',
      async (registered, expected) => {
        const { columnNames } = buildVoterSelectSql()
        const row: Array<string | null> = columnNames.map(() => null)
        row[0] = 'voter-1'
        row[columnNames.indexOf('Registered_Voter')] = registered
        query.mockResolvedValueOnce({ columns: [], rows: [[...row, 'false']] })

        const person = await service.findPerson('voter-1', DISTRICT_ID, {
          base: 'voters',
        })

        expect(person.registeredVoter).toBe(expected)
      },
    )

    // The webapp shows different copy for these two, so the distinction has to
    // survive the move to Databricks.
    it('says not-in-district when the district is scoped', async () => {
      query.mockResolvedValueOnce({ columns: [], rows: [] })

      await expect(
        service.findPerson('voter-1', DISTRICT_ID, { base: 'voters' }),
      ).rejects.toThrow('Person not found in district')
    })
  })

  describe('findPerson on a statewide district', () => {
    it('says no-such-person when the scope is the whole state', async () => {
      stubDistrict('State', 'CA', STATE_DISTRICT_ID)
      query.mockResolvedValueOnce({ columns: [], rows: [] })

      await expect(
        service.findPerson('voter-1', STATE_DISTRICT_ID, { base: 'voters' }),
      ).rejects.toThrow('Person with ID voter-1 not found')
    })
  })

  describe('recommended-lists aggregates', () => {
    const DISTRICT: DbxDistrict = {
      districtId: DISTRICT_ID,
      state: 'CA',
      districtType: 'US_Congressional_District',
      districtName: '29',
      useVoterOnlyPath: false,
      dataset: { base: 'voters' },
      table: 'goodparty_data_catalog.mart_gp_api.gp_api_voters',
    }
    const noFilters = (): FilterData => filtersSchema.parse({})

    it('countsForFilters takes a resolved district, no lookup', async () => {
      query.mockResolvedValueOnce({ columns: ['count_0'], rows: [['42']] })

      const counts = await service.countsForFilters(DISTRICT, [
        { filters: noFilters() },
      ])

      expect(counts).toEqual([{ count: 42 }])
      expect(findDistrictById).not.toHaveBeenCalled()
    })

    it('reads one count per variant, in the order given', async () => {
      query.mockResolvedValueOnce({
        columns: ['count_0', 'count_1'],
        rows: [['42', '7']],
      })

      const counts = await service.countsForFilters(DISTRICT, [
        { filters: noFilters() },
        { filters: noFilters() },
      ])

      expect(counts).toEqual([{ count: 42 }, { count: 7 }])
      expect(query).toHaveBeenCalledTimes(1)
    })

    const overrideIds = [
      '00000000-0000-4000-8000-000000000011',
      '00000000-0000-4000-8000-000000000012',
      '00000000-0000-4000-8000-000000000013',
    ]

    it('splits override sets into several statements, keeping order', async () => {
      const variants = Array.from({ length: 13 }, () => ({
        filters: filtersSchema.parse({ voterStatus: { in: ['Super'] } }),
        idOverrides: { include: overrideIds },
      }))
      appEnvOverrides.RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES =
        Buffer.byteLength(
          buildRecommendedListCountsSql({
            district: DISTRICT,
            variants: variants.slice(0, 3),
          }).sql,
          'utf8',
        )
      let next = 1
      query.mockImplementation(async (statement: { sql: string }) => {
        const columns = Array.from(
          { length: (statement.sql.match(/ AS count_\d+/g) ?? []).length },
          (_, index) => `count_${index}`,
        )
        const row = columns.map(() => String(next++))
        return { columns, rows: [row] }
      })

      const counts = await service.countsForFilters(DISTRICT, variants)

      expect(query.mock.calls.length).toBeGreaterThan(1)
      expect(counts).toEqual(variants.map((_, index) => ({ count: index + 1 })))
    })

    it('retries timed-out variants concurrently so the fallback costs one ceiling', async () => {
      let releaseRetry:
        | ((value: { columns: string[]; rows: string[][] }) => void)
        | undefined
      const pendingRetry = new Promise<{
        columns: string[]
        rows: string[][]
      }>((resolve) => {
        releaseRetry = resolve
      })
      query
        .mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))
        .mockReturnValueOnce(pendingRetry)
        .mockResolvedValueOnce({ columns: ['count_0'], rows: [['22']] })

      const countsPromise = service.countsForFilters(DISTRICT, [
        { filters: filtersSchema.parse({ hasCellPhone: true }) },
        { filters: noFilters() },
      ])

      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3))
      releaseRetry?.({ columns: ['count_0'], rows: [['11']] })
      await expect(countsPromise).resolves.toEqual([
        { count: 11 },
        { count: 22 },
      ])
    })

    it('does not fan out when the client cancelled the shared statement', async () => {
      query.mockRejectedValueOnce(new PeopleDbxClientAbortedError())

      await expect(
        service.countsForFilters(DISTRICT, [
          { filters: filtersSchema.parse({ hasCellPhone: true }) },
          { filters: noFilters() },
        ]),
      ).rejects.toThrow(PeopleDbxClientAbortedError)
      expect(query).toHaveBeenCalledTimes(1)
    })

    it('does not fan out when the warehouse is unreachable', async () => {
      query.mockRejectedValueOnce(new PeopleDbxUnavailableError('down'))

      await expect(
        service.countsForFilters(DISTRICT, [
          { filters: filtersSchema.parse({ hasCellPhone: true }) },
          { filters: noFilters() },
        ]),
      ).rejects.toThrow(BadGatewayException)
      expect(query).toHaveBeenCalledTimes(1)
    })

    it('does not repeat a shared failure no variant can explain', async () => {
      query.mockRejectedValueOnce(new Error('SQL compilation failed'))

      await expect(
        service.countsForFilters(DISTRICT, [
          { filters: filtersSchema.parse({ hasCellPhone: true }) },
          { filters: noFilters() },
        ]),
      ).rejects.toThrow('SQL compilation failed')
      expect(query).toHaveBeenCalledTimes(1)
    })

    it('stops retrying once the request abort signal fires', async () => {
      const aborter = new AbortController()
      query.mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))
      aborter.abort()

      await expect(
        requestAbortSignal.run(aborter.signal, () =>
          service.countsForFilters(DISTRICT, [
            { filters: filtersSchema.parse({ hasCellPhone: true }) },
            { filters: noFilters() },
          ]),
        ),
      ).rejects.toThrow(PeopleDbxClientAbortedError)
      expect(query).toHaveBeenCalledTimes(1)
    })

    it('retries a failed shared statement per variant so one slow variant costs one card', async () => {
      query
        .mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))
        .mockResolvedValueOnce({ columns: ['count_0'], rows: [['11']] })
        .mockRejectedValueOnce(new PeopleDbxTimeoutError(60_000))
        .mockResolvedValueOnce({ columns: ['count_0'], rows: [['33']] })

      const counts = await service.countsForFilters(DISTRICT, [
        { filters: filtersSchema.parse({ hasCellPhone: true }) },
        { filters: filtersSchema.parse({ voterStatus: { in: ['Super'] } }) },
        { filters: noFilters() },
      ])

      expect(query).toHaveBeenCalledTimes(4)
      expect(counts[0]).toEqual({ count: 11 })
      expect(counts[1]).toMatchObject({
        error: expect.any(GatewayTimeoutException),
      })
      expect(counts[2]).toEqual({ count: 33 })
    })

    it('isolates a single oversized variant in its own failed batch', async () => {
      const oversizedMarker = `'${overrideIds[0] ?? ''}'`
      appEnvOverrides.RECOMMENDED_LIST_STATEMENT_BUDGET_BYTES =
        Buffer.byteLength(
          buildRecommendedListCountsSql({
            district: DISTRICT,
            variants: [{ filters: noFilters() }],
          }).sql,
          'utf8',
        )
      query.mockImplementation(async (statement: { sql: string }) => {
        if (statement.sql.includes(oversizedMarker)) {
          throw new PeopleDbxStatementTooLargeError(17 * 1024 * 1024)
        }
        return { columns: ['count_0'], rows: [['42']] }
      })

      const counts = await service.countsForFilters(DISTRICT, [
        { filters: noFilters() },
        {
          filters: filtersSchema.parse({ voterStatus: { in: ['Super'] } }),
          idOverrides: { include: overrideIds },
        },
      ])

      expect(query).toHaveBeenCalledTimes(2)
      expect(counts[0]).toEqual({ count: 42 })
      expect(counts[1]).toMatchObject({
        error: expect.any(BadRequestException),
      })
    })

    it('asks the warehouse nothing when there is no variant to size', async () => {
      await expect(service.countsForFilters(DISTRICT, [])).resolves.toEqual([])
      expect(query).not.toHaveBeenCalled()
    })

    // The cut is the SQL's LIMIT, so this only has to sum what came back --
    // but summing is exactly where a door list's count comes from, and the
    // rows are strings off the wire.
    it('sums the ranked precincts the query returns', async () => {
      query.mockResolvedValueOnce({
        columns: ['county', 'precinct', 'voters'],
        rows: [
          ['Los Angeles', '001', '9000'],
          ['Los Angeles', '002', '4000'],
          ['Los Angeles', '003', '3000'],
        ],
      })

      const result = await service.rankPrecincts(DISTRICT, noFilters())

      expect(result).toEqual({
        precincts: [
          { county: 'Los Angeles', precinct: '001', voters: 9000 },
          { county: 'Los Angeles', precinct: '002', voters: 4000 },
          { county: 'Los Angeles', precinct: '003', voters: 3000 },
        ],
        totalVoters: 16000,
      })
    })

    it('reports an empty ranking as nobody rather than throwing', async () => {
      query.mockResolvedValueOnce({
        columns: ['county', 'precinct', 'voters'],
        rows: [],
      })

      const result = await service.rankPrecincts(DISTRICT, noFilters())

      expect(result).toEqual({ precincts: [], totalVoters: 0 })
    })
  })

  describe('findDistrictCells', () => {
    it('reads the district row and its people by cell', async () => {
      stubDistrict('City_Ward', 'WARD 1')
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [Array.from({ length: 34 }, () => '100')],
        })
        .mockResolvedValueOnce({
          columns: [],
          rows: [['65plus', 'female', '53017950100', 'black', '40']],
        })
        .mockResolvedValueOnce({
          columns: [],
          rows: [['53017950100', '1200']],
        })

      const result = await service.findDistrictCells(DISTRICT_ID, {
        base: 'voters',
      })

      expect(result.tractAdults).toEqual(new Map([['53017950100', 1200]]))

      expect(query.mock.calls[1]?.[0].sql).toContain('count(*) AS people')
      expect(result.district?.totalPopulation).toBe(100)
      expect(result.cells).toEqual([
        {
          ageBand: '65plus',
          gender: 'female',
          tract: '53017950100',
          race: 'black',
          count: 40,
        },
      ])
      expect(logger.error).not.toHaveBeenCalled()
    })
  })

  describe('findDistrictCells without tract adults', () => {
    it('keeps the district and its people when the tract read fails', async () => {
      stubDistrict('City_Ward', 'WARD 1')
      query
        .mockResolvedValueOnce({
          columns: [],
          rows: [Array.from({ length: 34 }, () => '100')],
        })
        .mockResolvedValueOnce({
          columns: [],
          rows: [['65plus', 'female', '53017950100', 'black', '40']],
        })
        .mockRejectedValueOnce(new Error('warehouse timeout'))

      const result = await service.findDistrictCells(DISTRICT_ID, {
        base: 'voters',
      })

      expect(result.tractAdults).toEqual(new Map())
      expect(result.cells).toHaveLength(1)
      expect(logger.warn).toHaveBeenCalledOnce()
    })
  })

  describe('findAnswerCells', () => {
    const PERSON_ID = '0190a1b2-0000-7000-8000-00000000000a'

    it('sums the answers by cell', async () => {
      stubDistrict('City_Ward', 'WARD 1')
      query.mockResolvedValueOnce({
        columns: [],
        rows: [['35to44', null, null, 'white', '1.5', '2']],
      })

      const cells = await service.findAnswerCells(
        DISTRICT_ID,
        { base: 'voters' },
        [{ personId: PERSON_ID, yes: 1 }],
      )

      expect(query.mock.calls[0]?.[0].sql).toContain(PERSON_ID)
      expect(cells).toEqual([
        {
          ageBand: '35to44',
          gender: null,
          tract: null,
          race: 'white',
          yes: 1.5,
          count: 2,
        },
      ])
    })

    it('reads nothing when nobody has answered', async () => {
      expect(
        await service.findAnswerCells(DISTRICT_ID, { base: 'voters' }, []),
      ).toEqual([])
      expect(query).not.toHaveBeenCalled()
    })
  })

  describe('walkableAreaRows', () => {
    it('reads each picked door with its residents, one row per door', async () => {
      stubDistrict('City', 'SPRINGFIELD')
      const a = '11111111-1111-4111-8111-111111111111'
      const b = '22222222-2222-4222-8222-222222222222'
      query.mockResolvedValueOnce({
        columns: ['lat', 'lng', 'personIds'],
        rows: [['39.78', '-89.65', `${a},${b}`]],
      })

      const rows = await service.walkableAreaRows(
        {
          districtId: DISTRICT_ID,
          filters: filtersSchema.parse({}),
          households: 40,
          tract: '17167000100',
        } as never,
        { base: 'voters' },
      )

      expect(rows).toEqual([
        {
          lat: 39.78,
          lng: -89.65,
          personIds: [a, b],
        },
      ])
      const [statement] = query.mock.calls[0] as [
        { sql: string; params: Array<{ value: string | null }> },
      ]
      expect(statement.sql).toContain('WITH points AS')
      expect(statement.params.map((p) => p.value)).toEqual(
        expect.arrayContaining(['40', '17167000100']),
      )
    })
  })
})
