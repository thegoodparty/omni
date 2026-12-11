import { HttpStatus } from '@nestjs/common'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest'
import {
  PeopleDbxClientAbortedError,
  PeopleDbxStatementClient,
  requestAbortSignal,
  PeopleDbxStatementTooLargeError,
  PeopleDbxTimeoutError,
  PeopleDbxUnavailableError,
  PeopleDbxWarehouseNotReadyError,
  statementIdCollector,
} from './peopleDbxStatement.client'
import type { DbxStatement } from './databricksVoterSql.util'
import { PEOPLE_DBX_HOSTNAME, PEOPLE_DBX_SCHEMA } from './peopleDbx.config'

const stmt = (sql: string): DbxStatement => ({ sql, params: [] })

const ENV_KEYS = [
  'PEOPLE_DATABRICKS_WAREHOUSE_ID',
  'PEOPLE_DATABRICKS_CLIENT_ID',
  'PEOPLE_DATABRICKS_CLIENT_SECRET',
  'PEOPLE_DATABRICKS_API_KEY',
] as const

const jsonResponse = (body: object) => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve(body),
})

const succeeded = (dataArray: Array<Array<string | null>>) => ({
  statement_id: 's1',
  status: { state: 'SUCCEEDED' },
  manifest: { schema: { columns: [{ name: 'count' }] } },
  result: { data_array: dataArray },
})

describe('PeopleDbxStatementClient', () => {
  const original = new Map<string, string | undefined>()
  const logError = vi.fn()
  const logWarn = vi.fn()
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<object>>
  let client: PeopleDbxStatementClient

  // Read through mock.calls rather than a side array: a test that overrides
  // the implementation with mockResolvedValue would stop feeding one.
  const callAt = (index: number) => {
    const [url, init] = fetchMock.mock.calls[index] ?? []
    return { url: String(url), init: init as RequestInit | undefined }
  }
  const callsMatching = (fragment: string) =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes(fragment))

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      original.set(key, process.env[key])
      delete process.env[key]
    }
    process.env.PEOPLE_DATABRICKS_WAREHOUSE_ID = 'wh1'
    process.env.PEOPLE_DATABRICKS_API_KEY = 'pat-token'

    fetchMock = vi.fn(() => Promise.resolve(jsonResponse(succeeded([['1']]))))
    vi.stubGlobal('fetch', fetchMock)
    logError.mockClear()
    logWarn.mockClear()
    client = new PeopleDbxStatementClient({
      setContext: vi.fn(),
      info: vi.fn(),
      warn: logWarn,
      error: logError,
      debug: vi.fn(),
    } as never)
  })

  afterEach(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('query', () => {
    it('submits against the catalog and schema the voter data lives in', async () => {
      await client.query(stmt('SELECT 1'))

      const body: Record<string, string> = JSON.parse(
        String(callAt(0).init?.body),
      )
      expect(callAt(0).url).toBe(
        `https://${PEOPLE_DBX_HOSTNAME}/api/2.0/sql/statements`,
      )
      expect(body).toMatchObject({
        statement: 'SELECT 1',
        catalog: 'goodparty_data_catalog',
        schema: PEOPLE_DBX_SCHEMA,
        format: 'JSON_ARRAY',
        disposition: 'INLINE',
        // Short on purpose: the long poll is not where the warehouse wait is
        // bounded (see the cold-start tests below).
        wait_timeout: '5s',
        on_wait_timeout: 'CONTINUE',
        warehouse_id: 'wh1',
      })
    })

    it('returns rows positionally with nulls preserved', async () => {
      fetchMock.mockResolvedValue(jsonResponse(succeeded([['7828', null]])))

      expect(await client.query(stmt('SELECT 1'))).toEqual({
        columns: ['count'],
        rows: [['7828', null]],
      })
    })

    it('polls a pending statement until it succeeds', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ statement_id: 's1', status: { state: 'PENDING' } }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ statement_id: 's1', status: { state: 'RUNNING' } }),
        )
        .mockResolvedValueOnce(jsonResponse(succeeded([['1']])))

      const result = await client.query(stmt('SELECT 1'))

      expect(result.rows).toEqual([['1']])
      expect(callAt(1).url).toContain('/api/2.0/sql/statements/s1')
      expect(callAt(1).init?.method).toBe('GET')
    })

    it('follows the chunk chain so a large page is not silently truncated', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            statement_id: 's1',
            status: { state: 'SUCCEEDED' },
            manifest: { schema: { columns: [{ name: 'id' }] } },
            result: {
              data_array: [['a']],
              next_chunk_internal_link: '/chunks/1',
            },
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ data_array: [['b']] }))

      expect((await client.query(stmt('SELECT 1'))).rows).toEqual([
        ['a'],
        ['b'],
      ])
    })

    it('surfaces a failed statement with the warehouse error message', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          statement_id: 's1',
          status: {
            state: 'FAILED',
            error: { message: 'INSUFFICIENT_PERMISSIONS' },
          },
        }),
      )

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        'Databricks statement FAILED: INSUFFICIENT_PERMISSIONS',
      )
    })

    it('surfaces an HTTP failure with its body', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 400,
        text: () => Promise.resolve('malformed statement'),
      })

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        /400: malformed statement/,
      )
    })

    // The distinct error type is what lets the caller answer 504 rather than
    // 500, matching how the Postgres path classifies SQLSTATE 57014.
    it('raises a typed timeout once the ceiling passes', async () => {
      const start = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => start)
      fetchMock.mockResolvedValue(
        jsonResponse({ statement_id: 's1', status: { state: 'RUNNING' } }),
      )

      const pending = client.query(stmt('SELECT 1'))
      vi.spyOn(Date, 'now').mockImplementation(() => start + 61_000)

      await expect(pending).rejects.toThrow(PeopleDbxTimeoutError)
    })

    it('cancels the statement and stops polling once the request aborts', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ statement_id: 's1', status: { state: 'RUNNING' } }),
      )
      const aborter = new AbortController()

      const pending = requestAbortSignal.run(aborter.signal, () =>
        client.query(stmt('SELECT 1')),
      )
      aborter.abort()

      await expect(pending).rejects.toThrow(PeopleDbxClientAbortedError)
      expect(callsMatching('/cancel')).toHaveLength(1)
    })

    // An agent tool caps the rows at the warehouse rather than pulling every
    // match into this process and cutting afterwards.
    it('sends a row limit when one is given, and none when it is not', async () => {
      await client.query(stmt('SELECT 1'), { rowLimit: 50001 })

      expect(JSON.parse(String(callAt(0).init?.body))).toMatchObject({
        row_limit: 50001,
      })

      fetchMock.mockClear()
      await client.query(stmt('SELECT 1'))
      expect(JSON.parse(String(callAt(0).init?.body))).not.toHaveProperty(
        'row_limit',
      )
    })

    // A pg-boss worker has no HTTP request to hang a signal on, so the tool
    // hands one in directly and the statement still stops.
    it('cancels the statement and stops polling once a passed-in signal aborts', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ statement_id: 's1', status: { state: 'RUNNING' } }),
      )
      const aborter = new AbortController()

      const pending = client.query(stmt('SELECT 1'), {
        signal: aborter.signal,
      })
      aborter.abort()

      await expect(pending).rejects.toThrow(PeopleDbxClientAbortedError)
      expect(callsMatching('/cancel')).toHaveLength(1)
    })

    it('does not poll a statement that already finished when the request aborts', async () => {
      const aborter = new AbortController()
      aborter.abort()

      const result = await requestAbortSignal.run(aborter.signal, () =>
        client.query(stmt('SELECT 1')),
      )

      expect(result.rows).toEqual([['1']])
    })

    // Reachable because id sets are inlined rather than bound: the contract
    // permits 100k ids per set, and the API rejects a statement over 16 MiB.
    // Measured against the real API, so the number is not a guess.
    it('refuses a statement over the API byte ceiling before sending it', async () => {
      const oversized = `SELECT ${'x'.repeat(16_777_217)}`

      await expect(client.query(stmt(oversized))).rejects.toThrow(
        PeopleDbxStatementTooLargeError,
      )
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('sends a statement that is just within the ceiling', async () => {
      const atLimit = 'S'.repeat(16_777_216)

      await client.query(stmt(atLimit))

      expect(fetchMock).toHaveBeenCalled()
    })

    it('refuses to run when no credential is configured', async () => {
      delete process.env.PEOPLE_DATABRICKS_API_KEY

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        PeopleDbxUnavailableError,
      )
    })

    // An expired or under-granted token is the failure this cutover is most
    // likely to hit, and it has to be distinguishable from a query error.
    it('classifies an auth rejection as unreachable, not a query error', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
        text: () => Promise.resolve('token expired'),
      })

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        PeopleDbxUnavailableError,
      )
    })

    it('classifies a warehouse 503 as unreachable', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 503,
        text: () => Promise.resolve('unavailable'),
      })

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        PeopleDbxUnavailableError,
      )
    })
  })

  describe('agent reads', () => {
    const genericFailure = /^People data statement failed$/

    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    it('cancels on warehouse wait timeout and bounds submit, poll and chunks', async () => {
      const deadline = new AbortController()
      const timeout = vi
        .spyOn(AbortSignal, 'timeout')
        .mockReturnValueOnce(deadline.signal)
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ statement_id: 's1', status: { state: 'PENDING' } }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            ...succeeded([['1']]),
            result: { next_chunk_internal_link: '/chunks/1' },
          }),
        )
        .mockImplementationOnce((_url, init) => {
          deadline.abort()
          init?.signal?.throwIfAborted()
          return Promise.resolve(jsonResponse({ data_array: [['2']] }))
        })

      const query = client.query(stmt('SELECT 1'), { agentRead: true })
      const failure = expect(query).rejects.toThrow(genericFailure)
      await vi.advanceTimersByTimeAsync(500)
      await failure

      expect(timeout).toHaveBeenCalledWith(30_000)
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(JSON.parse(String(callAt(0).init?.body))).toMatchObject({
        wait_timeout: '20s',
        on_wait_timeout: 'CANCEL',
      })
      expect(callAt(1).url).toMatch(/\/sql\/statements\/s1$/)
      expect(callAt(2).url).toMatch(/\/chunks\/1$/)
      const signal = callAt(0).init?.signal
      expect(signal?.aborted).toBe(true)
      expect(callAt(1).init?.signal).toBe(signal)
      expect(callAt(2).init?.signal).toBe(signal)
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'timeout',
          err: expect.objectContaining({ code: 'timeout' }),
        },
        'people-db agent statement failed',
      )
    })

    it('warns once if deadline cleanup fails', async () => {
      const deadline = new AbortController()
      vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
      const statementId = '01234567-89ab-4def-8123-456789abcdef'
      fetchMock
        .mockImplementationOnce(async () => {
          deadline.abort()
          return jsonResponse({
            statement_id: statementId,
            status: { state: 'RUNNING' },
          })
        })
        .mockResolvedValueOnce({
          ok: false,
          status: HttpStatus.SERVICE_UNAVAILABLE,
          text: () => Promise.resolve('synthetic cancel response body'),
        })

      await expect(
        client.query(stmt('SELECT 1'), { agentRead: true }),
      ).rejects.toMatchObject({
        code: 'timeout',
        message: 'People data statement failed',
      })
      await vi.advanceTimersByTimeAsync(0)

      expect(callsMatching('/cancel')).toHaveLength(1)
      expect(logWarn).toHaveBeenCalledExactlyOnceWith(
        'people-db agent statement cleanup failed',
      )
      expect(logError).toHaveBeenCalledTimes(1)
    })

    it('reports HTTP failures without their response body', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: HttpStatus.FORBIDDEN,
        text: () => Promise.resolve('synthetic warehouse error marker'),
      })

      const query = client.query(stmt('SELECT 1'), { agentRead: true })
      await expect(query).rejects.toThrow(genericFailure)
      await expect(query).rejects.not.toHaveProperty('cause')
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'unavailable',
          statusCode: HttpStatus.FORBIDDEN,
          err: expect.objectContaining({
            code: 'unavailable',
            message: 'People data statement failed',
          }),
        },
        'people-db agent statement failed',
      )
    })

    it.each([HttpStatus.REQUEST_TIMEOUT, HttpStatus.GATEWAY_TIMEOUT])(
      'reports HTTP %s as a timeout',
      async (status) => {
        fetchMock.mockResolvedValue({
          ok: false,
          status,
          text: () => Promise.resolve('synthetic marker'),
        })
        await expect(
          client.query(stmt('SELECT 1'), { agentRead: true }),
        ).rejects.toThrow(genericFailure)
        expect(logError).toHaveBeenCalledExactlyOnceWith(
          {
            category: 'timeout',
            statusCode: status,
            err: expect.objectContaining({ code: 'timeout' }),
          },
          'people-db agent statement failed',
        )
      },
    )

    it('reports a statement too large to submit', async () => {
      const param = { name: 'value', type: 'STRING' as const, value: 'example' }
      await expect(
        client.query(
          {
            sql: 'SELECT :value',
            params: Array.from({ length: 10_001 }, () => param),
          },
          { agentRead: true },
        ),
      ).rejects.toThrow(genericFailure)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'statement_too_large',
          err: expect.objectContaining({ code: 'statement_too_large' }),
        },
        'people-db agent statement failed',
      )
    })

    it('reports failed statements using only safe warehouse metadata', async () => {
      const marker = 'synthetic private marker'
      const statementId = '01234567-89ab-4def-8123-456789abcdef'
      fetchMock.mockResolvedValue(
        jsonResponse({
          statement_id: statementId,
          status: { state: 'FAILED', error: { message: marker } },
          result: { data_array: [[marker]] },
        }),
      )

      await expect(
        client.query(
          {
            sql: `SELECT :value /* ${marker} */`,
            params: [{ name: 'value', type: 'STRING', value: marker }],
          },
          { agentRead: true },
        ),
      ).rejects.toThrow(genericFailure)
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'statement_failed',
          statementState: 'FAILED',
          statementId,
          err: expect.objectContaining({
            code: 'statement_failed',
            message: 'People data statement failed',
          }),
        },
        'people-db agent statement failed',
      )
      expect(JSON.stringify(logError.mock.calls)).not.toContain(marker)
    })

    it('reports a warehouse cancellation without a caller abort', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          status: { state: 'CANCELED', error: { message: 'synthetic marker' } },
        }),
      )

      await expect(
        client.query(stmt('SELECT 1'), { agentRead: true }),
      ).rejects.toThrow(genericFailure)
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'statement_canceled',
          statementState: 'CANCELED',
          err: expect.objectContaining({ code: 'statement_canceled' }),
        },
        'people-db agent statement failed',
      )
    })

    it('reports malformed warehouse results without logging their contents', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ ...succeeded([['1']]), result: { data_array: [9] } }),
      )
      await expect(
        client.query(stmt('SELECT 1'), { agentRead: true }),
      ).rejects.toThrow(genericFailure)
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        {
          category: 'invalid_result_shape',
          err: expect.objectContaining({ code: 'invalid_result_shape' }),
        },
        'people-db agent statement failed',
      )
    })

    it('rejects an aborted caller before submitting', async () => {
      const caller = new AbortController()
      const reason = new Error('synthetic caller abort')
      caller.abort(reason)

      await expect(
        client.query(stmt('SELECT 1'), {
          agentRead: true,
          signal: caller.signal,
        }),
      ).rejects.toBe(reason)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(logError).not.toHaveBeenCalled()
    })

    it('preserves caller abort when cleanup fails', async () => {
      const caller = new AbortController()
      const reason = new Error('synthetic caller abort')
      fetchMock
        .mockImplementationOnce(async () => {
          caller.abort(reason)
          return jsonResponse({
            statement_id: 's1',
            status: { state: 'RUNNING' },
          })
        })
        .mockRejectedValueOnce(new Error('synthetic cancel failure'))

      await expect(
        client.query(stmt('SELECT 1'), {
          agentRead: true,
          signal: caller.signal,
        }),
      ).rejects.toBe(reason)
      await vi.advanceTimersByTimeAsync(0)

      expect(callsMatching('/cancel')).toHaveLength(1)
      expect(logError).not.toHaveBeenCalled()
      expect(logWarn).toHaveBeenCalledExactlyOnceWith(
        'people-db agent statement cleanup failed',
      )
    })

    it('does not return rows when the request aborts at the end of polling', async () => {
      const request = new AbortController()
      const reason = new Error('synthetic request abort')
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ statement_id: 's1', status: { state: 'PENDING' } }),
        )
        .mockImplementationOnce(() => {
          request.abort(reason)
          return Promise.resolve(jsonResponse(succeeded([['1']])))
        })

      const query = requestAbortSignal.run(request.signal, () =>
        client.query(stmt('SELECT 1'), { agentRead: true }),
      )
      const failure = expect(query).rejects.toBe(reason)
      await vi.advanceTimersByTimeAsync(500)
      await failure

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(logError).not.toHaveBeenCalled()
    })
  })

  // A cold-starting warehouse accepts the submit and holds the statement in
  // PENDING without ever executing it: on 2026-11-17 all 87 statements
  // submitted during an 18.9-minute boot were cancelled at the 60s ceiling
  // after running for zero milliseconds. The waiting side is what these pin:
  // it gets seconds, and only until the warehouse picks the statement up.
  describe('a statement the warehouse has not started', () => {
    // Each fetch is a round trip, and the poll loop sleeps 500ms between them;
    // fake timers drive both so the two sides of the ceiling are exact.
    const startPending = (state: string) => {
      fetchMock.mockResolvedValue(
        jsonResponse({ statement_id: 's1', status: { state } }),
      )
      return client.query(stmt('SELECT 1'))
    }

    // The short ceiling is evidence-driven, so a test that wants it has to give
    // the client the history it needs: watch the warehouse serve one statement,
    // then stay silent past WAREHOUSE_SERVING_WINDOW_MS. That silence is also
    // what the window is under test for -- remove it, or widen it so any
    // earlier execution still counts, and the pending statement below survives
    // to the full budget instead of failing in seconds.
    const serveThenGoQuiet = async () => {
      await client.query(stmt('SELECT 0'))
      await vi.advanceTimersByTimeAsync(61_000)
    }

    it.each(['PENDING', 'QUEUED'])(
      'gives up in seconds once the warehouse has gone quiet in %s',
      async (state) => {
        vi.useFakeTimers()
        await serveThenGoQuiet()
        const failure = startPending(state).then(
          () => null,
          (e: PeopleDbxWarehouseNotReadyError) => e,
        )
        await vi.advanceTimersByTimeAsync(70_000)

        const err = await failure
        expect(err).toBeInstanceOf(PeopleDbxWarehouseNotReadyError)
        expect(err?.state).toBe(state)
        // Seconds, not the whole budget: the caller answers 503 and the reader
        // retries instead of watching a minute-long spinner. Advancing past the
        // full budget is what makes this fail on a crisp assertion rather than
        // a test timeout when the window is widened to keep the evidence fresh.
        expect(err?.elapsedMs).toBeLessThan(15_000)
        // Cancelling frees the queue behind a boot, so the next retry is not
        // waiting behind this statement too.
        expect(callsMatching('/cancel')).toHaveLength(1)
      },
    )

    // The cancel is fire-and-forget, but which log it writes decides what an
    // agent read's diagnostics carry: the non-agent one attaches the vendor's
    // response body. An agent read can reach this branch -- the warehouse's own
    // CANCEL on submit is not a client invariant -- so the flag has to travel
    // with this cancel as it does on the abort and full-budget ones.
    it("keeps an agent read's cleanup failure out of the vendor log", async () => {
      vi.useFakeTimers()
      await serveThenGoQuiet()
      const statementId = '01234567-89ab-4def-8123-456789abcdef'
      fetchMock.mockImplementation((url) =>
        String(url).includes('/cancel')
          ? Promise.reject(new Error('synthetic cancel failure'))
          : Promise.resolve(
              jsonResponse({
                statement_id: statementId,
                status: { state: 'PENDING' },
              }),
            ),
      )

      const failure = client
        .query(stmt('SELECT 1'), { agentRead: true })
        .catch((err: Error) => err)
      await vi.advanceTimersByTimeAsync(15_000)
      await vi.advanceTimersByTimeAsync(0)

      expect(await failure).toMatchObject({ code: 'statement_failed' })
      expect(callsMatching('/cancel')).toHaveLength(1)
      expect(logWarn).toHaveBeenCalledExactlyOnceWith(
        'people-db agent statement cleanup failed',
      )
    })

    // The population a deploy creates, and the false 503 an earlier round of
    // review found: a process that has never served a read has no record to
    // spend, and a missing record is not evidence about a warehouse the whole
    // fleet shares. Prod runs 4 to 24 tasks and every deploy replaces them
    // all, while the release train's burst after that deploy queues reads for
    // up to a minute without the warehouse being cold (ENG-11574). Failing
    // such a read at 10s is a hard failure for work that would have run, and
    // it pages. With no record the client keeps the full budget.
    //
    // The limit this leaves, and why it is accepted: a task idle past the
    // window looks the same as a warehouse that stopped, so it does take the
    // short ceiling. That half of the heuristic is documented in AGENTS.md
    // ("Two ceilings") rather than fixed here, because closing it needs a
    // timestamp shared across tasks.
    it('keeps the full budget for a queued statement it has no evidence about', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          Date.now() - startedAt >= 20_000
            ? jsonResponse(succeeded([['1']]))
            : jsonResponse({
                statement_id: 's1',
                status: { state: 'PENDING' },
              }),
        ),
      )

      const queued = client.query(stmt('SELECT 1'))
      await vi.advanceTimersByTimeAsync(25_000)

      expect((await queued).rows).toEqual([['1']])
      expect(callsMatching('/cancel')).toHaveLength(0)
    })

    // Same absence of evidence, and the statement really is stuck. The answer
    // is unchanged -- not-ready, because it never executed -- so a boot still
    // answers the 503 that pages; only the wait is the full budget, which is
    // the price of not guessing.
    it('answers not-ready at the full budget when there is no evidence at all', async () => {
      vi.useFakeTimers()
      const failure = startPending('PENDING').then(
        () => null,
        (e: PeopleDbxWarehouseNotReadyError) => e,
      )
      await vi.advanceTimersByTimeAsync(70_000)

      const err = await failure
      expect(err).toBeInstanceOf(PeopleDbxWarehouseNotReadyError)
      expect(err?.elapsedMs).toBeGreaterThanOrEqual(60_000)
      expect(callsMatching('/cancel')).toHaveLength(1)
    })

    // The other side of the change, and the one a wrong fix breaks: a query
    // that IS executing keeps the full 60s budget. The measured reads on this
    // path take 2.4-20.1s, so a 20s RUNNING statement has to keep succeeding
    // long after the cold-start ceiling has passed.
    it('still gives an executing statement the full budget', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          Date.now() - startedAt >= 20_000
            ? jsonResponse(succeeded([['1']]))
            : jsonResponse({
                statement_id: 's1',
                status: { state: 'RUNNING' },
              }),
        ),
      )

      const pending = client.query(stmt('SELECT 1'))
      await vi.advanceTimersByTimeAsync(25_000)

      expect((await pending).rows).toEqual([['1']])
      expect(callsMatching('/cancel')).toHaveLength(0)
    })

    // A cold start is the usual shape: the submit is PENDING, the warehouse
    // comes up mid-flight, and the read then runs past the short ceiling. Only
    // the transition onto an executing state earns the rest of the budget, so
    // deleting that flip would turn every cold-started read into a 503.
    it('keeps going once a pending statement starts executing', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      fetchMock.mockImplementation(() => {
        const elapsed = Date.now() - startedAt
        if (elapsed >= 20_000) {
          return Promise.resolve(jsonResponse(succeeded([['1']])))
        }
        return Promise.resolve(
          jsonResponse({
            statement_id: 's1',
            status: { state: elapsed >= 2_000 ? 'RUNNING' : 'PENDING' },
          }),
        )
      })

      const pending = client.query(stmt('SELECT 1'))
      await vi.advanceTimersByTimeAsync(25_000)

      expect((await pending).rows).toEqual([['1']])
      expect(callsMatching('/cancel')).toHaveLength(0)
    })

    // PENDING is not only a boot signal: on a warm warehouse it means queued
    // behind a busy cluster, which ENG-11574 measured at up to a minute. That
    // read used to succeed, so it keeps the full budget -- the evidence being
    // that this same client just saw the warehouse execute something.
    it('keeps the full budget for a queued statement while the warehouse serves', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      let calls = 0
      fetchMock.mockImplementation(() => {
        calls += 1
        // The first statement completes at once, which is what tells the
        // client the warehouse is up rather than booting.
        if (calls === 1) {
          return Promise.resolve(jsonResponse(succeeded([['1']])))
        }
        return Promise.resolve(
          Date.now() - startedAt >= 20_000
            ? jsonResponse(succeeded([['2']]))
            : jsonResponse({
                statement_id: 's2',
                status: { state: 'PENDING' },
              }),
        )
      })

      await client.query(stmt('SELECT 1'))
      const queued = client.query(stmt('SELECT 2'))
      await vi.advanceTimersByTimeAsync(25_000)

      expect((await queued).rows).toEqual([['2']])
      expect(callsMatching('/cancel')).toHaveLength(0)
    })
  })

  describe('startCsvExport', () => {
    it('reports an export the warehouse never started as not ready', async () => {
      vi.useFakeTimers()
      fetchMock.mockResolvedValue(
        jsonResponse({ statement_id: 's1', status: { state: 'PENDING' } }),
      )

      const failure = client
        .startCsvExport(stmt('SELECT 1'))
        .catch((err: PeopleDbxWarehouseNotReadyError) => err)
      // No prior execution, so this export gets the full budget before it is
      // answered not-ready: the short ceiling needs evidence (evidenceSaysCold).
      await vi.advanceTimersByTimeAsync(70_000)

      expect(await failure).toBeInstanceOf(PeopleDbxWarehouseNotReadyError)
    })

    it('requests external CSV links and returns chunk zero', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          statement_id: 's1',
          status: { state: 'SUCCEEDED' },
          manifest: { total_row_count: 898598, total_chunk_count: 26 },
          result: {
            external_links: [
              {
                chunk_index: 0,
                external_link: 'https://s3/chunk0',
                next_chunk_internal_link: '/chunks/1',
              },
            ],
          },
        }),
      )

      const result = await client.startCsvExport(stmt('SELECT 1'))

      const body: Record<string, string> = JSON.parse(
        String(callAt(0).init?.body),
      )
      expect(body).toMatchObject({
        format: 'CSV',
        disposition: 'EXTERNAL_LINKS',
        wait_timeout: '0s',
      })
      expect(result).toEqual({
        statementId: 's1',
        totalRows: 898598,
        totalChunks: 26,
        firstChunk: {
          externalLink: 'https://s3/chunk0',
          nextChunkLink: '/chunks/1',
        },
      })
    })

    // A succeeded export always carries chunk 0 — even an empty result set gets
    // one holding the header row. Missing means broken, and an empty download
    // would read as a legitimate answer.
    it('throws rather than reporting an export with no first chunk', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          statement_id: 's1',
          status: { state: 'SUCCEEDED' },
          result: {},
        }),
      )

      await expect(client.startCsvExport(stmt('SELECT 1'))).rejects.toThrow(
        'returned no first chunk',
      )
    })
  })

  describe('fetchCsvChunk', () => {
    it('resolves a chunk link and the one after it', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          external_links: [
            {
              chunk_index: 1,
              external_link: 'https://s3/chunk1',
              next_chunk_internal_link: '/chunks/2',
            },
          ],
        }),
      )

      expect(await client.fetchCsvChunk('/chunks/1')).toEqual({
        externalLink: 'https://s3/chunk1',
        nextChunkLink: '/chunks/2',
      })
    })

    it('throws on a linkless chunk instead of ending the export early', async () => {
      fetchMock.mockResolvedValue(jsonResponse({}))

      await expect(client.fetchCsvChunk('/chunks/1')).rejects.toThrow(
        'returned no link',
      )
    })
  })

  describe('OAuth M2M', () => {
    beforeEach(() => {
      delete process.env.PEOPLE_DATABRICKS_API_KEY
      process.env.PEOPLE_DATABRICKS_CLIENT_ID = 'client'
      process.env.PEOPLE_DATABRICKS_CLIENT_SECRET = 'secret'
    })

    it('mints a token and reuses it across statements', async () => {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.includes('/oidc/v1/token')
            ? jsonResponse({ access_token: 'minted', expires_in: 3600 })
            : jsonResponse(succeeded([['1']])),
        ),
      )

      await client.query(stmt('SELECT 1'))
      await client.query(stmt('SELECT 2'))

      expect(callsMatching('/oidc/v1/token')).toHaveLength(1)
      expect(callAt(0).init?.body).toBe(
        'grant_type=client_credentials&scope=all-apis',
      )
      const statementInit = callAt(1).init
      expect(
        (statementInit?.headers as Record<string, string>).Authorization,
      ).toBe('Bearer minted')
    })

    // findPeople runs its count and page under Promise.all, so the first read
    // on a cold cache always has two callers racing for the token.
    it('mints once when concurrent statements race a cold token', async () => {
      let releaseToken: (() => void) | undefined
      const tokenGate = new Promise<void>((resolve) => {
        releaseToken = resolve
      })
      fetchMock.mockImplementation(async (url: string) => {
        if (url.includes('/oidc/v1/token')) {
          await tokenGate
          return jsonResponse({ access_token: 'minted', expires_in: 3600 })
        }
        return jsonResponse(succeeded([['1']]))
      })

      const both = Promise.all([
        client.query(stmt('SELECT 1')),
        client.query(stmt('SELECT 2')),
      ])
      releaseToken?.()
      await both

      expect(callsMatching('/oidc/v1/token')).toHaveLength(1)
    })

    it('lets the next caller retry after a failed mint', async () => {
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve({
          ok: false,
          status: 429,
          text: () => Promise.resolve('rate limited'),
        }),
      )
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.includes('/oidc/v1/token')
            ? jsonResponse({ access_token: 'minted', expires_in: 3600 })
            : jsonResponse(succeeded([['1']])),
        ),
      )

      await expect(client.query(stmt('SELECT 1'))).rejects.toThrow(
        PeopleDbxUnavailableError,
      )
      // A rejected in-flight promise must not be left cached, or one blip
      // would wedge every later request.
      await expect(client.query(stmt('SELECT 2'))).resolves.toBeDefined()
    })
  })

  // The statement id is the join key from a slow request in Loki to query
  // history, so it has to survive the failure paths -- a statement that times
  // out never settles, and those are the requests worth chasing.
  it('records the statement id even when the statement fails', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        statement_id: '01ef-timeout',
        status: { state: 'FAILED', error: { message: 'nope' } },
      }),
    )

    const ids: string[] = []
    await expect(
      statementIdCollector.run(ids, () => client.query(stmt('SELECT 1'))),
    ).rejects.toThrow()

    expect(ids).toEqual(['01ef-timeout'])
  })
})
