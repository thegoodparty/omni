import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common'
import { lowerFirst } from 'lodash'
import { Prisma, PrismaClient } from '../generated/election-prisma'
import { retryReadOnLockConflict } from './shared/util/retryOnLockConflict.util'
import {
  getElectionDatabaseUrl,
  isDatabaseAuthError,
  isRetryableDatabaseRead,
  refreshDatabaseCredentials,
} from '@/prisma/util/databaseCredentials.util'

// Gated on its own flag rather than on LOG_LEVEL, matching PrismaService.
// gp-api deploys LOG_LEVEL=debug in prod, so gating on it would serialize
// every election query — with parameters — onto the request event loop and
// ship it to Loki. The level is gated alongside the listener so the engine
// does not emit the event at all when it is off.
const enableQueryLogging = process.env.ENABLE_QUERY_LOGGING === 'true'

const PRISMA_LOG_LEVELS = [
  'info',
  'warn',
  'error',
  ...(enableQueryLogging ? ['query' as Prisma.LogLevel] : []),
]

// Previews share one small Aurora across ~10 concurrent PR stacks, so they get
// the same cap gp-api's own pool takes in docker-entrypoint.sh. dev/prod take
// 50: at the 24-task prod max, doubled during a deploy, that is 2,400
// connections against the cluster's 5,000 cap.
const CONNECTION_LIMIT = process.env.IS_PREVIEW === 'true' ? '5' : '50'

// The nightly gp-data-platform swap takes ACCESS EXCLUSIVE locks on the
// election tables one at a time, so a read joining two of them can hold one
// the swap still needs while waiting on one it already has. Postgres breaks
// that cycle after deadlock_timeout (1s) by cancelling one side: the read, or
// the swap itself (2026-11-02). Giving up a lock wait well under 1s means a
// read always backs off first, the swap finishes, and the retry reads the new
// tables. Only this client's sessions get it; the swap keeps its own.
const LOCK_TIMEOUT = '200ms'
const OLD_CLIENT_GRACE_MS = 60_000

// Exported so the lock-conflict test can build a client that gives up at the
// same point without the retry extension, keeping the assertion tied to this
// value rather than a copy of it.
export const withLockTimeout = (databaseUrl: string): string => {
  const url = new URL(databaseUrl)
  url.searchParams.set(
    'options',
    [url.searchParams.get('options'), `-c lock_timeout=${LOCK_TIMEOUT}`]
      .filter(Boolean)
      .join(' '),
  )
  return url.toString()
}

type BaseElectionDbClient = PrismaClient<Prisma.PrismaClientOptions, 'query'>

const withReadRetries = (client: BaseElectionDbClient) =>
  client.$extends(retryReadOnLockConflict)

export type ElectionDbPrismaClient = ReturnType<typeof withReadRetries>

const ELECTION_MODEL_PROPS: Set<string> = new Set(
  Object.values(Prisma.ModelName).map((name) => lowerFirst(String(name))),
)

const RAW_READ_METHODS = new Set(['$queryRaw', '$queryRawUnsafe'])

const NOT_INITIALIZED_ERROR =
  'election-db client not initialized — check ELECTION_DATABASE_URL and ' +
  'the boot logs for the initialization error'

/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-type-assertion */
const readProperty = (target: object, prop: PropertyKey): object | undefined =>
  Reflect.get(target, prop, target) as object | undefined

const bindProperty = (
  target: object,
  prop: PropertyKey,
): object | undefined => {
  const value = readProperty(target, prop)
  return typeof value === 'function' ? value.bind(target) : value
}

const applyProperty = async (
  target: object,
  prop: string,
  args: readonly never[],
): Promise<object> => {
  const value = readProperty(target, prop)
  if (typeof value !== 'function') {
    throw new Error(`election-db client has no ${prop}`)
  }
  return await Reflect.apply(value, target, args)
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-type-assertion */

@Injectable()
export class ElectionDbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ElectionDbService.name)
  private activeClient?: ElectionDbPrismaClient
  private activeProxy?: ElectionDbPrismaClient
  private refreshPromise: Promise<boolean> | null = null
  private readonly retiredClients = new Set<ElectionDbPrismaClient>()

  get instance(): ElectionDbPrismaClient {
    this.requireClient()
    if (!this.activeProxy) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      this.activeProxy = new Proxy(
        {},
        {
          get: (_target, prop) => {
            const client = this.requireClient()
            if (typeof prop === 'string' && ELECTION_MODEL_PROPS.has(prop)) {
              return this.modelDelegateProxy(prop)
            }
            return this.clientProperty(client, prop)
          },
        },
      ) as ElectionDbPrismaClient
    }
    return this.activeProxy
  }

  private requireClient(): ElectionDbPrismaClient {
    if (!this.activeClient) {
      throw new Error(NOT_INITIALIZED_ERROR)
    }
    return this.activeClient
  }

  private clientProperty(
    client: ElectionDbPrismaClient,
    prop: string | symbol,
  ): object | undefined {
    if (prop === 'then') return undefined
    const value = readProperty(client, prop)
    if (typeof value !== 'function') return value
    if (typeof prop === 'string' && RAW_READ_METHODS.has(prop)) {
      return (...args: never[]) =>
        this.callWithAuthRetry<object>(async () => {
          const current = this.requireClient()
          return await applyProperty(current, prop, args)
        })
    }
    return bindProperty(client, prop)
  }

  private modelDelegateProxy(modelProp: string): object {
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          const client = this.requireClient()
          const delegate = readProperty(client, modelProp)
          if (!delegate) {
            return undefined
          }
          const value = readProperty(delegate, prop)
          if (typeof value !== 'function') return value
          if (typeof prop === 'string' && isRetryableDatabaseRead(prop)) {
            return (...args: never[]) =>
              this.callWithAuthRetry<object>(async () => {
                const current = this.requireClient()
                const currentDelegate = readProperty(current, modelProp)
                if (!currentDelegate) {
                  throw new Error(`election-db client has no ${modelProp}`)
                }
                return await applyProperty(currentDelegate, prop, args)
              })
          }
          return bindProperty(delegate, prop)
        },
      },
    )
  }

  private async callWithAuthRetry<T>(call: () => Promise<T>): Promise<T> {
    const failedClient = this.requireClient()
    try {
      return await call()
    } catch (err) {
      if (!(err instanceof Error) || !isDatabaseAuthError(err)) throw err
      const refreshed = await this.refreshCredential(failedClient)
      if (!refreshed) throw err
      return await call()
    }
  }

  private async refreshCredential(
    failedClient: ElectionDbPrismaClient,
  ): Promise<boolean> {
    if (this.activeClient !== failedClient) return true
    if (this.refreshPromise) return this.refreshPromise
    this.refreshPromise = this.doRefreshCredential(failedClient).finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  private async doRefreshCredential(
    failedClient: ElectionDbPrismaClient,
  ): Promise<boolean> {
    const refreshed = await refreshDatabaseCredentials(undefined, {
      force: true,
    })
    if (!refreshed) return false
    const url = getElectionDatabaseUrl()
    if (!url) return false

    let next: ElectionDbPrismaClient
    try {
      next = await this.buildClient(url, true)
    } catch (err) {
      this.logger.error(
        { err },
        'election-db client rebuild after credential refresh failed',
      )
      return false
    }

    if (this.activeClient !== failedClient) {
      this.retireClient(next)
      return true
    }
    this.activeClient = next
    this.retireClient(failedClient)
    return true
  }

  private retireClient(client: ElectionDbPrismaClient): void {
    this.retiredClients.add(client)
    const timer = setTimeout(() => {
      this.retiredClients.delete(client)
      void client.$disconnect().catch((err: Error) => {
        this.logger.warn(
          { err },
          'Retired election-db client disconnect failed',
        )
      })
    }, OLD_CLIENT_GRACE_MS)
    timer.unref()
  }

  // A satellite database must never take down the whole gp-api monolith at
  // boot — fail soft here and let a request-time call to `.instance` surface
  // the misconfiguration instead. Note this is deliberately weaker than the
  // migration gate: `prisma migrate deploy` for this schema stays fatal in
  // docker-entrypoint.sh, so a genuinely broken deploy still fails loudly.
  async onModuleInit() {
    const url = process.env.ELECTION_DATABASE_URL
    if (!url) {
      this.logger.warn(
        'ELECTION_DATABASE_URL is not set; election-db client not initialized',
      )
      return
    }
    try {
      this.activeClient = await this.buildClient(url)
    } catch (err) {
      this.logger.error(
        { err },
        'election-db client could not be initialized — every election-backed ' +
          'route will fail until this is resolved',
      )
    }
  }

  async onModuleDestroy() {
    await this.activeClient?.$disconnect()
    await Promise.all(
      [...this.retiredClients].map((client) => client.$disconnect()),
    )
    this.retiredClients.clear()
  }

  private async buildClient(
    databaseUrl: string,
    throwOnAuthError = false,
  ): Promise<ElectionDbPrismaClient> {
    const url = new URL(databaseUrl)
    url.searchParams.set('connection_limit', CONNECTION_LIMIT)
    // A request that cannot get a connection fails after this long. At 20s a
    // burst from one machine caller (81k reads in 20 minutes on 2026-10-19)
    // left tens of thousands of requests parked in the pool queue, and the
    // health probe on the same tasks stalled past its 10s timeout. Failing the
    // queue fast sheds the excess instead of holding it.
    url.searchParams.set('pool_timeout', '5')
    url.searchParams.set('connect_timeout', '5')
    const clientUrl = withLockTimeout(url.toString())

    const client: BaseElectionDbClient = new PrismaClient<
      Prisma.PrismaClientOptions,
      'query'
    >({
      log: PRISMA_LOG_LEVELS.map((level) => ({
        emit: 'event',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        level: level as Prisma.LogLevel,
      })),
      errorFormat: 'pretty',
      datasources: {
        // Named `db` to match prisma-election/schema/schema.prisma, which keeps
        // that name so the 38 `@db.*` native-type attributes in the copied
        // model files resolve — Prisma namespaces them by datasource name.
        db: { url: clientUrl },
      },
    })

    enableQueryLogging &&
      client.$on('query', (event: Prisma.QueryEvent) => {
        this.logger.debug(
          {
            query: event.query,
            params: event.params,
            durationMs: event.duration,
          },
          'Completed SQL query',
        )
      })

    try {
      await client.$connect()
    } catch (err) {
      if (
        throwOnAuthError &&
        err instanceof Error &&
        isDatabaseAuthError(err)
      ) {
        await Promise.resolve(client.$disconnect()).catch(() => undefined)
        throw err
      }
      // Two different failures wear the same catch, and storing the client is
      // right for only one of them.
      //
      // Prisma raises PrismaClientInitializationError for both, so the class
      // alone cannot tell them apart — `errorCode` can. A reachability
      // failure carries a P-code (P1001 "can't reach database server") and is
      // transient: Aurora was cold, the next query reconnects, so keep the
      // client. A packaging or configuration fault — a missing query engine
      // binary, an unparseable URL — carries no code and can never succeed,
      // so rethrow and leave `activeClient` unset. `.instance` then names the
      // real problem instead of every query dying on the same opaque engine
      // error, which is how a missing engine reached preview and failed 116
      // E2E tests on specs that touch no election data.
      const unrecoverable =
        err instanceof Prisma.PrismaClientInitializationError && !err.errorCode
      if (unrecoverable) {
        throw err
      }
      // Error, not debug: boot still succeeds by design, so this line is the
      // only signal that election routes are degraded.
      this.logger.error(
        { err },
        'election-db connect failed; retrying lazily on first query',
      )
    }
    return withReadRetries(client)
  }
}
