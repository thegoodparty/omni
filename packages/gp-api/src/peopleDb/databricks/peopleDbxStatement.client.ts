import { AsyncLocalStorage } from 'node:async_hooks'
import { HttpException, HttpStatus, Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { type Span, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api'
import { z } from 'zod'
import {
  PEOPLE_DBX_CATALOG,
  PEOPLE_DBX_SCHEMA,
  resolvePeopleDbxConfig,
  type PeopleDbxConfig,
} from './peopleDbx.config'
import type { DbxParam, DbxStatement } from './databricksVoterSql.util'

// Ceiling for the poll, well past the submit's own wait. Serverless warehouse
// resume can eat the first 10-20s after an idle period, so on a cold warehouse
// this is the part that spends it: the submit's 10s wait expires and the
// warehouse cancels the statement, rather than this ceiling firing. The ceiling
// is what stops a registered statement that runs long after it started, and it
// stays loose for the same reason it always was — the long tail here is compute
// startup, and killing it would turn every post-idle request into a 504.
const STATEMENT_TIMEOUT_MS = 60_000

// The API's hard ceiling on the statement field, measured against it directly:
// a 20MB statement is rejected with "must not exceed a length of 16777216
// bytes". Reachable because id sets are inlined rather than bound — the
// contract permits 200k ids per set, and a request carrying `filters.id` plus
// both id-override pairs can exceed it.
const MAX_STATEMENT_BYTES = 16_777_216

// Measured against the API: "20000 parameters were given but the limit is
// 10000". Bound values are the norm here, so this is the ceiling that a
// pathologically wide filter selection would hit first.
const MAX_STATEMENT_PARAMETERS = 10_000
const POLL_INTERVAL_MS = 500

// How long an ordinary inline read waits inline before the warehouse stops it.
//
// 10s is past what a read that is actually returning rows costs: over the 14
// days to 2026-12-12 the prod warehouse answered 809k gp-api statements at an
// execution p99 of 0.7s, and the 1,651 that ran past 10s did so almost entirely
// on compile and capacity queueing, not on the scan (median execution of that
// group was 0.75s). So a read still waiting at 10s is one the product should
// retry rather than hold a request open for, and the queue behind it is better
// off with the statement gone.
//
// The one arrival where that trade is close is the first read after a long idle
// (`waiting_for_compute_duration_ms` over 5s: 225 statements in 14 days, 7.5% of
// reads arriving more than 10 minutes after the last one, against 0.21% of
// reads overall). Those are a cold warehouse's resume cost, which the product
// retries; they are not a reason to hold every other read open for them.
const DEFAULT_INLINE_WAIT_SECONDS = 10

const TOKEN_EXPIRY_SKEW_MS = 60_000

// Transport failures (DNS, a reset socket) are retried the same short way the
// CSV chunk fetcher does: three attempts with linear backoff. The budget stays
// small because the caller is waiting and a POST that failed after it reached
// the warehouse can create another statement.
const FETCH_ATTEMPTS = 3
const FETCH_BACKOFF_MS = 250

const RESULT_ROW = z.array(z.string().nullable())

const statementResponseSchema = z.object({
  statement_id: z.string().optional(),
  status: z.object({
    state: z.string(),
    error: z.object({ message: z.string().optional() }).optional(),
  }),
  manifest: z
    .object({
      total_row_count: z.number().optional(),
      total_chunk_count: z.number().optional(),
      schema: z
        .object({ columns: z.array(z.object({ name: z.string() })) })
        .optional(),
    })
    .optional(),
  result: z
    .object({
      data_array: z.array(RESULT_ROW).optional(),
      next_chunk_internal_link: z.string().optional(),
      external_links: z
        .array(
          z.object({
            chunk_index: z.number(),
            external_link: z.string(),
            row_count: z.number().optional(),
            next_chunk_internal_link: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
})

const chunkResponseSchema = z.object({
  data_array: z.array(RESULT_ROW).optional(),
  next_chunk_internal_link: z.string().optional(),
  external_links: z
    .array(
      z.object({
        chunk_index: z.number(),
        external_link: z.string(),
        row_count: z.number().optional(),
        next_chunk_internal_link: z.string().optional(),
      }),
    )
    .optional(),
})

const tokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number().optional(),
})

type StatementResponse = z.infer<typeof statementResponseSchema>

// Statement ids for whatever runs inside the current async context. The read
// log carries them so a slow request in Loki can be joined to Databricks query
// history, where the wait-before-compilation actually shows up. Threading an
// id back through every builder and service signature would have touched six
// call sites to carry a diagnostic; this stays out of the shapes entirely.
export const statementIdCollector = new AsyncLocalStorage<string[]>()

// Aborted when the HTTP request running this read closes before its response
// finishes (see app.ts). Carried the same way as the collector above, for the
// same reason: no builder or service signature changes. Absent outside a
// request (crons, queues), where nothing can abort.
export const requestAbortSignal = new AsyncLocalStorage<AbortSignal>()

// Recorded at SUBMIT, not on completion: a statement that times out or fails
// throws before it ever settles, and those are the requests the join key
// exists to chase. The id is assigned by the submit response, so it is already
// known by then.
const recordStatementId = (id?: string): void => {
  if (id) statementIdCollector.getStore()?.push(id)
}

export type PeopleDbxRows = {
  columns: string[]
  rows: Array<Array<string | null>>
}

export type PeopleDbxCsvChunk = {
  externalLink: string
  nextChunkLink: string | null
}

export type PeopleDbxCsvExport = {
  statementId: string
  totalRows: number
  totalChunks: number
  firstChunk: PeopleDbxCsvChunk
}

// A statement that outlived the ceiling. Distinct from a query error so the
// caller can classify it the way the Postgres path classifies 57014: a loud,
// alertable 504 rather than a generic 500.
export class PeopleDbxTimeoutError extends Error {
  constructor(elapsedMs: number) {
    super(`Databricks statement exceeded ${elapsedMs}ms`)
  }
}

// The HTTP request that asked for this read closed before it finished: a
// debounced wizard edit superseded it, or the tab went away. 499 is not a
// server fault and sits below the route alert's >= 500 filter, which is the
// point: the 17 voter-query 504s of 2026-10-21 14:07Z were a pile-up of
// superseded count reads that kept the warehouse busy long after nobody was
// waiting for them.
export class PeopleDbxClientAbortedError extends HttpException {
  constructor() {
    super('Client closed request', 499)
  }
}

// Caused by the size of the caller's selection, so the caller translates this
// to a 400 rather than a 500: it is actionable input, not a broken service.
export class PeopleDbxStatementTooLargeError extends Error {
  constructor(bytes: number) {
    super(
      `Databricks statement is ${bytes} bytes, over the ` +
        `${MAX_STATEMENT_BYTES}-byte limit`,
    )
  }
}

// Voter data has no second source behind it, so every way of failing to reach
// Databricks funnels through this one type and the caller answers 502. That
// matters beyond tidiness: a district with no voters is a MEANINGFUL null that
// the product renders as "no constituent data for this office", so an auth or
// connectivity failure must never be able to present as that.
export class PeopleDbxUnavailableError extends Error {
  readonly status?: number

  // Takes a cause because the failure worth classifying most often carries its
  // detail one level down: undici's `fetch failed` names nothing, and the
  // `SocketError: other side closed` underneath it is the whole diagnosis.
  constructor(reason: string, options?: ErrorOptions & { status?: number }) {
    super(`Databricks voter data is unreachable: ${reason}`, options)
    this.status = options?.status
  }
}

class PeopleDbxResponseError extends Error {
  constructor(
    message: string,
    readonly status: number | 'FAILED' | 'CANCELED' | 'CLOSED',
  ) {
    super(message)
  }
}

const tracer = trace.getTracer('gp-api.databricks')
const statementIdSchema = z.guid()

// 404 belongs here: the statement id in a poll URL comes from a submit we just
// made, so a miss means the warehouse expired the result out from under us, not
// that we built a bad route.
const UNREACHABLE_STATUSES = new Set([401, 403, 404, 429, 502, 503, 504])
const SUCCEEDED = 'SUCCEEDED'
const SUBMIT_STATEMENT_PATH = '/api/2.0/sql/statements'

// Failures that happen before a connection exists, so the request never
// reached the warehouse and retrying it cannot duplicate a statement.
const PRE_CONNECTION_CODES = new Set([
  'EAI_AGAIN',
  'ENOTFOUND',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
])

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const describeError = (err: Error): string =>
  err.cause instanceof Error
    ? `${err.message}: ${err.cause.message}`
    : err.message

const isAbortError = (err: Error): boolean =>
  err.name === 'AbortError' || err.name === 'TimeoutError'

const isPreConnectionError = (err: Error): boolean => {
  const { code } = err as Error & { code?: string }
  if (code !== undefined && PRE_CONNECTION_CODES.has(code)) return true
  return err.cause instanceof Error && isPreConnectionError(err.cause)
}

@Injectable()
export class PeopleDbxStatementClient {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(PeopleDbxStatementClient.name)
  }

  private token: { value: string; expiresAt: number } | null = null

  // The token fetch in flight, if any. Without this, concurrent callers that
  // all observe an absent or expired token each issue their own OIDC request:
  // findPeople alone fires a count and a page under Promise.all, so the very
  // first voter read after an expiry is already a race. A burst that trips the
  // OIDC rate limit surfaces as 502s, and voter reads have no second source to
  // fall back on.
  private tokenFetch: Promise<string> | null = null

  private config(): PeopleDbxConfig {
    const config = resolvePeopleDbxConfig()
    if (!config) {
      throw new PeopleDbxUnavailableError(
        'PEOPLE_DATABRICKS_SERVER_HOSTNAME, PEOPLE_DATABRICKS_HTTP_PATH and a ' +
          'credential must all be set',
      )
    }
    return config
  }

  // Rows come back positionally as strings (or null) under JSON_ARRAY, which
  // is why callers coerce per column rather than trusting a driver's typing.
  //
  // `signal` is for callers outside an HTTP request — a pg-boss worker — where
  // requestAbortSignal has nothing to carry. Either one cancels the statement
  // and stops the poll.
  //
  // `rowLimit` caps the statement at the warehouse. It bounds what the API will
  // hand back, so it protects this process's memory, whereas cutting rows after
  // the fact only protects the caller's context.
  //
  // The submit CANCELS at the warehouse when its wait expires, so a read that
  // is still queueing or compiling at the deadline is stopped rather than left
  // running. That is what makes `signal` meaningful during the submit: a caller
  // that gives up has nothing left to cancel, because the warehouse already
  // stopped the statement, and no caller can orphan one by aborting before its
  // id arrives. `startCsvExport` deliberately does not do this — an export has
  // to outlive the request that asked for it, so it submits with `0s` and polls.
  async query(
    statement: DbxStatement,
    options: { signal?: AbortSignal; rowLimit?: number; agentRead?: true } = {},
  ): Promise<PeopleDbxRows> {
    const agent = options.agentRead
      ? {
          caller: AbortSignal.any(
            [options.signal, requestAbortSignal.getStore()].filter(
              (value) => value !== undefined,
            ),
          ),
          deadline: AbortSignal.timeout(30_000),
        }
      : undefined
    const signal = agent
      ? AbortSignal.any([agent.caller, agent.deadline])
      : options.signal
    return this.statementSpan(
      'INLINE',
      async (span, config, submitted) => {
        const startedAt = Date.now()
        const first = await this.post(
          config,
          statement,
          {
            statement: statement.sql,
            catalog: PEOPLE_DBX_CATALOG,
            schema: PEOPLE_DBX_SCHEMA,
            format: 'JSON_ARRAY',
            disposition: 'INLINE',
            wait_timeout: options.agentRead
              ? '20s'
              : `${DEFAULT_INLINE_WAIT_SECONDS}s`,
            on_wait_timeout: 'CANCEL',
          },
          options.rowLimit,
          options.agentRead ? signal : undefined,
        )
        submitted(first.statement_id)
        // `on_wait_timeout: 'CANCEL'` is how this read stops waiting, so a
        // statement the warehouse cancelled while nobody was aborting it is the
        // wait expiring, not a broken query. It has to surface as the timeout
        // every caller already handles — a 504 the product reads as retryable —
        // rather than as an unmapped response error, which would reach the
        // boundary as a 500 and tell the user nothing. The agent path keeps its
        // own classification (`statement_canceled`), so it is left alone.
        const settled = await this.awaitCompletion(
          config,
          first,
          startedAt,
          signal,
          options.agentRead,
        ).catch((err: unknown) => {
          if (
            !options.agentRead &&
            err instanceof PeopleDbxResponseError &&
            err.status === 'CANCELED'
          ) {
            // A cancelled request's statement is cancelled at the warehouse
            // too, so it comes back CANCELED even though the CANCELLED was the
            // HTTP request's own doing. Answering 504 would put a superseded
            // read into the >=500 alert filter as a server fault; 499 says what
            // happened.
            if (signal?.aborted || requestAbortSignal.getStore()?.aborted) {
              throw new PeopleDbxClientAbortedError()
            }
            throw new PeopleDbxTimeoutError(Date.now() - startedAt)
          }
          throw err
        })
        const columns =
          settled.manifest?.schema?.columns.map((column) => column.name) ?? []
        const rows = [...(settled.result?.data_array ?? [])]
        let next = settled.result?.next_chunk_internal_link ?? null
        let chunks = 0
        while (next) {
          const chunk = await this.fetchJson(
            config,
            next,
            chunkResponseSchema,
            options.agentRead ? signal : undefined,
          )
          rows.push(...(chunk.data_array ?? []))
          next = chunk.next_chunk_internal_link ?? null
          chunks++
        }
        span.setAttributes({
          'databricks.row_count': rows.length,
          'databricks.extra_chunk_count': chunks,
        })
        return { columns, rows }
      },
      agent,
    )
  }

  // Kicks off a CSV export and returns as soon as the chunk PLAN is ready.
  // SUCCEEDED here does NOT mean every byte is written — chunks materialize
  // lazily on fetch, which is what lets the download start streaming within
  // seconds of the request instead of after the whole export.
  async startCsvExport(statement: DbxStatement): Promise<PeopleDbxCsvExport> {
    return this.statementSpan('EXTERNAL_LINKS', (span, config, submitted) =>
      this.csvExportPlan(config, statement, span, submitted),
    )
  }

  private async csvExportPlan(
    config: PeopleDbxConfig,
    statement: DbxStatement,
    span: Span,
    submitted: (statementId?: string) => void,
  ): Promise<PeopleDbxCsvExport> {
    const startedAt = Date.now()
    const first = await this.post(config, statement, {
      statement: statement.sql,
      catalog: PEOPLE_DBX_CATALOG,
      schema: PEOPLE_DBX_SCHEMA,
      format: 'CSV',
      disposition: 'EXTERNAL_LINKS',
      wait_timeout: '0s',
    })
    submitted(first.statement_id)
    const settled = await this.awaitCompletion(config, first, startedAt)
    span.setAttributes({
      'databricks.row_count': settled.manifest?.total_row_count ?? 0,
      'databricks.chunk_count': settled.manifest?.total_chunk_count ?? 0,
    })
    const [link] = settled.result?.external_links ?? []
    // A succeeded export always carries chunk 0, even for an empty result set
    // (verified: that chunk holds the header row alone, matching what Postgres
    // COPY ... HEADER TRUE writes). No link means something is wrong, and an
    // empty download would present as a legitimate answer.
    if (!link) {
      throw new Error('Databricks CSV export returned no first chunk')
    }
    return {
      statementId: settled.statement_id ?? '',
      totalRows: settled.manifest?.total_row_count ?? 0,
      totalChunks: settled.manifest?.total_chunk_count ?? 0,
      firstChunk: {
        externalLink: link.external_link,
        nextChunkLink: link.next_chunk_internal_link ?? null,
      },
    }
  }

  // Presigned links expire in ~15 minutes, so a long export has to re-request
  // them as it goes rather than resolving the whole chain up front. A chunk the
  // manifest promised but that comes back linkless throws rather than ending
  // the chain: silently stopping there would hand the user a truncated voter
  // export that looks complete.
  async fetchCsvChunk(link: string): Promise<PeopleDbxCsvChunk> {
    const config = this.config()
    const chunk = await this.fetchJson(config, link, chunkResponseSchema)
    const [external] = chunk.external_links ?? []
    if (!external) {
      throw new Error(`Databricks CSV chunk ${link} returned no link`)
    }
    return {
      externalLink: external.external_link,
      nextChunkLink: external.next_chunk_internal_link ?? null,
    }
  }

  // One span for the whole statement lifecycle: submit, the poll wait, and the
  // chunk drain. The individual status polls are excluded from undici
  // instrumentation (see otel.ts) because a CSV export issues ~120 identical
  // GETs, so without this span the warehouse wait — the dominant cost on every
  // voter read — would still read as an unexplained gap in the trace.
  //
  // Deliberately NOT carrying the SQL: statements inline id sets up to the 16MB
  // ceiling, and span attributes are not the place for that. `statementIds` on
  // the read log remains the join key into Databricks query history.
  private statementSpan<T>(
    disposition: 'INLINE' | 'EXTERNAL_LINKS',
    op: (
      span: Span,
      config: PeopleDbxConfig,
      submitted: (statementId?: string) => void,
    ) => Promise<T>,
    agent?: { caller: AbortSignal; deadline: AbortSignal },
  ): Promise<T> {
    return tracer.startActiveSpan(
      'databricks.statement',
      {
        kind: SpanKind.CLIENT,
        attributes: {
          'db.system.name': 'databricks',
          'databricks.disposition': disposition,
        },
      },
      async (span) => {
        let statementId: string | undefined
        try {
          agent?.caller.throwIfAborted()
          agent?.deadline.throwIfAborted()
          const config = this.config()
          span.setAttributes({
            'server.address': config.hostname,
            'databricks.warehouse_id': config.warehouseId,
          })
          const result = await op(span, config, (id) => {
            statementId = agent ? statementIdSchema.safeParse(id).data : id
            recordStatementId(statementId)
            if (statementId) {
              span.setAttribute('databricks.statement_id', statementId)
            }
          })
          agent?.caller.throwIfAborted()
          agent?.deadline.throwIfAborted()
          span.setStatus({ code: SpanStatusCode.OK })
          return result
        } catch (err) {
          if (agent) {
            agent.caller.throwIfAborted()
            const unavailable = err instanceof PeopleDbxUnavailableError
            const status =
              unavailable || err instanceof PeopleDbxResponseError
                ? err.status
                : undefined
            const category =
              agent.deadline.aborted ||
              err instanceof PeopleDbxTimeoutError ||
              (err instanceof DOMException && err.name === 'TimeoutError') ||
              status === HttpStatus.REQUEST_TIMEOUT ||
              status === HttpStatus.GATEWAY_TIMEOUT
                ? 'timeout'
                : status === 'CANCELED'
                  ? 'statement_canceled'
                  : err instanceof PeopleDbxStatementTooLargeError
                    ? 'statement_too_large'
                    : err instanceof z.ZodError || err instanceof SyntaxError
                      ? 'invalid_result_shape'
                      : unavailable
                        ? 'unavailable'
                        : 'statement_failed'
            const safeError = Object.assign(
              new Error('People data statement failed'),
              { code: category },
            )
            span.recordException(safeError)
            span.setStatus({ code: SpanStatusCode.ERROR, message: category })
            this.logger.error(
              {
                err: safeError,
                category,
                ...(typeof status === 'number' && { statusCode: status }),
                ...(typeof status === 'string' && { statementState: status }),
                ...(statementId && { statementId }),
              },
              'people-db agent statement failed',
            )
            throw safeError
          }
          span.recordException(err instanceof Error ? err : String(err))
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          })
          throw err
        } finally {
          span.end()
        }
      },
    )
  }

  private async awaitCompletion(
    config: PeopleDbxConfig,
    initial: StatementResponse,
    startedAt: number,
    signal?: AbortSignal,
    agentRead?: true,
  ): Promise<StatementResponse> {
    let current = initial
    while (current.status.state !== SUCCEEDED) {
      const { state, error } = current.status
      if (state === 'FAILED' || state === 'CANCELED' || state === 'CLOSED') {
        throw new PeopleDbxResponseError(
          `Databricks statement ${state}: ` +
            (error?.message ?? 'no error message'),
          state,
        )
      }
      if (signal?.aborted || requestAbortSignal.getStore()?.aborted) {
        this.cancel(config, current.statement_id, agentRead)
        throw new PeopleDbxClientAbortedError()
      }
      const elapsed = Date.now() - startedAt
      if (elapsed > STATEMENT_TIMEOUT_MS) {
        this.cancel(config, current.statement_id, agentRead)
        throw new PeopleDbxTimeoutError(elapsed)
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
      if (!current.statement_id) {
        throw new Error('Databricks statement is pending with no statement_id')
      }
      current = await this.fetchJson(
        config,
        `/api/2.0/sql/statements/${current.statement_id}`,
        statementResponseSchema,
        agentRead ? signal : undefined,
      )
    }
    signal?.throwIfAborted()
    return current
  }

  // Fire-and-forget: an abandoned statement keeps the warehouse busy, but a
  // failed cancel must not replace the timeout the caller needs to see.
  private cancel(
    config: PeopleDbxConfig,
    statementId?: string,
    agentRead?: true,
  ): void {
    if (!statementId) return
    // Cancel usually runs because the HTTP request was aborted. Run it outside
    // that request's abort context so a transport failure is retried rather
    // than read as a client abort, which would leave the statement running.
    requestAbortSignal
      .exit(() =>
        this.request(
          config,
          `/api/2.0/sql/statements/${statementId}/cancel`,
          'POST',
        ),
      )
      .catch((err: unknown) => {
        if (agentRead) {
          this.logger.warn('people-db agent statement cleanup failed')
          return
        }
        this.logger.warn({ err, statementId }, 'Failed to cancel dbx statement')
      })
  }

  private async post(
    config: PeopleDbxConfig,
    statement: DbxStatement,
    body: Record<string, string>,
    rowLimit?: number,
    signal?: AbortSignal,
  ): Promise<StatementResponse> {
    const bytes = Buffer.byteLength(body.statement ?? '', 'utf8')
    if (bytes > MAX_STATEMENT_BYTES) {
      throw new PeopleDbxStatementTooLargeError(bytes)
    }
    if (statement.params.length > MAX_STATEMENT_PARAMETERS) {
      throw new PeopleDbxStatementTooLargeError(statement.params.length)
    }
    const response = await this.request(
      config,
      SUBMIT_STATEMENT_PATH,
      'POST',
      body,
      statement.params,
      rowLimit,
      signal,
    )
    return statementResponseSchema.parse(await response.json())
  }

  private async fetchJson<T extends z.ZodTypeAny>(
    config: PeopleDbxConfig,
    path: string,
    schema: T,
    signal?: AbortSignal,
  ): Promise<z.infer<T>> {
    const response = await this.request(
      config,
      path,
      'GET',
      undefined,
      undefined,
      undefined,
      signal,
    )
    return schema.parse(await response.json())
  }

  private async request(
    config: PeopleDbxConfig,
    path: string,
    method: 'GET' | 'POST',
    body?: Record<string, string>,
    params?: DbxParam[],
    rowLimit?: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    signal?.throwIfAborted()
    const token = await this.accessToken(config)
    const aborted = (): boolean =>
      Boolean(signal?.aborted || requestAbortSignal.getStore()?.aborted)
    // The submit POST is not idempotent: if the warehouse accepted it but the
    // response never arrived, a retry leaves an orphan statement (a CSV export
    // keeps running). Retry it only when the connection never existed.
    const retryAnyTransportFailure = !(
      method === 'POST' && path === SUBMIT_STATEMENT_PATH
    )
    let lastError: Error | undefined
    let response: Response | undefined
    for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
      if (attempt > 1) await delay(FETCH_BACKOFF_MS * (attempt - 1))
      try {
        response = await fetch(`https://${config.hostname}${path}`, {
          method,
          signal,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: body
            ? JSON.stringify({
                ...body,
                warehouse_id: config.warehouseId,
                ...(params && params.length > 0 ? { parameters: params } : {}),
                ...(rowLimit !== undefined && { row_limit: rowLimit }),
              })
            : undefined,
        })
        break
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        if (aborted() || isAbortError(error)) {
          throw new PeopleDbxClientAbortedError()
        }
        lastError = error
        if (!retryAnyTransportFailure && !isPreConnectionError(error)) {
          break
        }
      }
    }
    if (!response) {
      throw new PeopleDbxUnavailableError(
        `${method} ${path} failed: ${
          lastError ? describeError(lastError) : 'transport failure'
        }`,
        { cause: lastError },
      )
    }
    if (!response.ok) {
      const body = await response.text()
      // 401/403 is an expired or under-granted credential — the failure this
      // cutover is most likely to hit, and the one worth naming precisely.
      if (UNREACHABLE_STATUSES.has(response.status)) {
        throw new PeopleDbxUnavailableError(
          `${method} ${path} returned ${response.status}: ${body}`,
          { status: response.status },
        )
      }
      throw new PeopleDbxResponseError(
        `Databricks ${method} ${path} failed with ${response.status}: ${body}`,
        response.status,
      )
    }
    return response
  }

  private async accessToken(config: PeopleDbxConfig): Promise<string> {
    if (config.accessToken) return config.accessToken
    const cached = this.token
    if (cached && cached.expiresAt > Date.now()) return cached.value
    if (this.tokenFetch) return this.tokenFetch
    if (!config.oauthClientId || !config.oauthClientSecret) {
      throw new PeopleDbxUnavailableError('no usable credential is configured')
    }
    // Assigned before the first await so a concurrent caller in the same tick
    // sees it, and cleared on settle so a failed fetch does not poison the
    // next attempt.
    this.tokenFetch = this.fetchToken(config).finally(() => {
      this.tokenFetch = null
    })
    return this.tokenFetch
  }

  private async fetchToken(config: PeopleDbxConfig): Promise<string> {
    const credential = Buffer.from(
      `${config.oauthClientId}:${config.oauthClientSecret}`,
    ).toString('base64')
    let lastError: Error | undefined
    let response: Response | undefined
    for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
      if (attempt > 1) await delay(FETCH_BACKOFF_MS * (attempt - 1))
      try {
        response = await fetch(`https://${config.hostname}/oidc/v1/token`, {
          method: 'POST',
          signal: AbortSignal.timeout(8_000),
          headers: {
            Authorization: `Basic ${credential}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: 'grant_type=client_credentials&scope=all-apis',
        })
        break
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
      }
    }
    if (!response) {
      throw new PeopleDbxUnavailableError(
        `token request failed: ${
          lastError ? describeError(lastError) : 'transport failure'
        }`,
        { cause: lastError },
      )
    }
    if (!response.ok) {
      throw new PeopleDbxUnavailableError(
        `token request returned ${response.status}: ${await response.text()}`,
        { status: response.status },
      )
    }
    const parsed = tokenResponseSchema.parse(await response.json())
    this.token = {
      value: parsed.access_token,
      expiresAt:
        Date.now() + (parsed.expires_in ?? 3600) * 1000 - TOKEN_EXPIRY_SKEW_MS,
    }
    return parsed.access_token
  }
}
