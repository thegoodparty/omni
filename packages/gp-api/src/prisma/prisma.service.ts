import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { lowerFirst } from 'lodash'
import { PinoLogger } from 'nestjs-pino'
import { Prisma, PrismaClient } from '../generated/prisma'
import { requireEnv } from '@/shared/util/env.util'
import {
  isDatabaseAuthError,
  isRetryableDatabaseRead,
  refreshDatabaseCredentials,
  startDatabaseCredentialRefresh,
  stopDatabaseCredentialRefresh,
} from './util/databaseCredentials.util'

const enableQueryLogging = process.env.ENABLE_QUERY_LOGGING === 'true'
const OLD_CLIENT_GRACE_MS = 60_000

// The listener below was already gated, but the log LEVEL was not: with
// LOG_LEVEL=debug in prod the engine kept emitting a query event per statement
// with nobody listening. Gating both means the engine stops producing them.
const PRISMA_LOG_LEVELS = [
  'info',
  'warn',
  'error',
  ...(enableQueryLogging ? ['query' as Prisma.LogLevel] : []),
]

const RAW_QUERY_METHODS = new Set([
  '$queryRaw',
  '$queryRawUnsafe',
  '$executeRaw',
  '$executeRawUnsafe',
])

type ModelDelegate = Record<string, (args: object) => Promise<object>>

type BuiltClient = {
  base: PrismaClient
  client: PrismaClient
}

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
    throw new Error(`Prisma client has no ${prop}`)
  }
  return await Reflect.apply(value, target, args)
}
/* eslint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-type-assertion */

/* eslint-disable @typescript-eslint/no-unsafe-declaration-merging */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger: PinoLogger
  private baseClient: PrismaClient
  private client: PrismaClient
  private generation = 1
  private refreshPromise: Promise<boolean> | null = null
  private readonly retiredClients = new Set<PrismaClient>()

  constructor(logger: PinoLogger) {
    this.logger = logger
    this.logger.setContext(PrismaService.name)
    const built = this.buildClient(requireEnv('DATABASE_URL'), this.generation)
    this.baseClient = built.base
    this.client = built.client

    return new Proxy(this, {
      has: (target, prop) => prop in target || prop in target.client,
      get: (target, prop) => {
        if (prop in target) return bindProperty(target, prop)
        if (typeof prop === 'string' && RAW_QUERY_METHODS.has(prop)) {
          return (...args: never[]) => target.runWithCredentialRetry(prop, args)
        }
        if (prop === '$transaction') {
          return (...args: never[]) =>
            target.runWithCredentialRetry('$transaction', args)
        }
        return bindProperty(target.client, prop)
      },
    }) as PrismaService
  }

  private buildClient(url: string, generation: number): BuiltClient {
    const base = new PrismaClient({
      log: PRISMA_LOG_LEVELS.map((level) => ({
        emit: 'event',
        // Prisma log level from string config — Prisma types the config array loosely
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
        level: level as Prisma.LogLevel,
      })),
      errorFormat: 'pretty',
      datasourceUrl: url,
    })

    enableQueryLogging &&
      base.$on('query', (event: Prisma.QueryEvent) => {
        this.logger.debug(
          {
            query: event.query,
            ...(!event.query.includes('"agent_message"') && {
              params: event.params,
            }),
            durationMs: event.duration,
          },
          'Completed SQL Query',
        )
      })

    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const client = base.$extends(
      Prisma.defineExtension({
        name: 'refreshDatabaseCredentialOnAuthFailure',
        query: {
          $allOperations: async ({ model, operation, args, query }) => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-unsafe-return
              return await query(args)
            } catch (err) {
              if (!(err instanceof Error) || !isDatabaseAuthError(err)) {
                throw err
              }
              const refreshed = await this.ensureCredential(generation)
              if (!refreshed || !isRetryableDatabaseRead(operation)) {
                throw err
              }
              // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
              return await this.retryOnCurrentBaseClient(model, operation, args)
            }
          },
        },
      }),
    ) as PrismaClient

    return { base, client }
  }

  private async retryOnCurrentBaseClient(
    model: string | undefined,
    operation: string,
    args: object,
  ): Promise<object> {
    if (!model) {
      throw new Error('Cannot retry a raw query without a model')
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    const delegates = this.baseClient as PrismaClient &
      Record<string, ModelDelegate | undefined>
    const delegate = delegates[lowerFirst(model)]
    const method = delegate?.[operation]
    if (!delegate || !method) {
      throw new Error(`Prisma client has no ${operation} on ${model}`)
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return await method.call(delegate, args)
  }

  private async runWithCredentialRetry(
    method: string,
    args: never[],
  ): Promise<object> {
    const run = async (client: PrismaClient): Promise<object> =>
      await applyProperty(client, method, args)
    const generation = this.generation
    try {
      return await run(this.client)
    } catch (err) {
      if (!(err instanceof Error) || !isDatabaseAuthError(err)) throw err
      const refreshed = await this.ensureCredential(generation)
      if (!refreshed) throw err
      return await run(this.client)
    }
  }

  private async ensureCredential(generation: number): Promise<boolean> {
    if (this.generation !== generation) return true
    return await this.refreshCredential(true)
  }

  private async refreshCredential(force: boolean): Promise<boolean> {
    if (this.refreshPromise) return this.refreshPromise
    this.refreshPromise = this.doRefreshCredential(force).finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  private async doRefreshCredential(force: boolean): Promise<boolean> {
    const refreshed = await refreshDatabaseCredentials(this.logger, {
      force,
    })
    if (!refreshed) return false
    const url = process.env.DATABASE_URL
    if (!url) return false

    let candidate: PrismaClient | undefined
    let next: BuiltClient
    try {
      next = this.buildClient(url, this.generation + 1)
      candidate = next.base
      await next.base.$connect()
    } catch (err) {
      await Promise.resolve(candidate?.$disconnect()).catch(() => undefined)
      this.logger.warn(
        { err },
        'Prisma client rebuild after credential refresh failed',
      )
      return false
    }

    const previous = this.baseClient
    this.generation += 1
    this.baseClient = next.base
    this.client = next.client
    this.retireClient(previous)
    this.logger.info('Rebuilt Prisma client after database credential refresh')
    return true
  }

  private retireClient(client: PrismaClient): void {
    this.retiredClients.add(client)
    const timer = setTimeout(() => {
      this.retiredClients.delete(client)
      void client.$disconnect().catch((err: Error) => {
        this.logger.warn({ err }, 'Retired Prisma client disconnect failed')
      })
    }, OLD_CLIENT_GRACE_MS)
    timer.unref()
  }

  async onModuleInit() {
    await this.client.$connect()
    startDatabaseCredentialRefresh(this.logger)
  }

  async onModuleDestroy() {
    stopDatabaseCredentialRefresh()
    await this.client.$disconnect()
    await Promise.all(
      [...this.retiredClients].map((client) => client.$disconnect()),
    )
    this.retiredClients.clear()
  }
}

/* eslint-disable @typescript-eslint/no-empty-object-type */
export interface PrismaService extends PrismaClient<
  Prisma.PrismaClientOptions,
  'query'
> {}
/* eslint-enable @typescript-eslint/no-empty-object-type */
/* eslint-enable @typescript-eslint/no-unsafe-declaration-merging */
