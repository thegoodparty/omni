import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type QueryArgs = {
  model?: string
  operation: string
  args: object
  query: (args: object) => Promise<object>
}

type ExtensionArgs = {
  query?: { $allOperations?: (args: QueryArgs) => Promise<object> }
}

type ExtensionFactory = (client: {
  $extends: (extension: ExtensionArgs) => ExtensionArgs
}) => ExtensionArgs

type ClientState = {
  index: number
  datasourceUrl?: string
  failAuth: boolean
  calls: string[]
  disconnectCalls: number
}

type QueryHandler = (event: {
  query: string
  params: string
  duration: number
}) => void

const { send, clients, queryHandlers, config } = vi.hoisted(() => {
  process.env.ENABLE_QUERY_LOGGING = 'true'
  return {
    send: vi.fn(),
    clients: [] as ClientState[],
    queryHandlers: [] as QueryHandler[],
    config: { failConnectClientIndex: -1 },
  }
})

vi.mock('../generated/prisma', async () => {
  const actual = await vi.importActual<typeof import('../generated/prisma')>(
    '../generated/prisma',
  )
  const authError = () =>
    new actual.Prisma.PrismaClientKnownRequestError(
      'Authentication failed against database server',
      { code: 'P1000', clientVersion: '6.19.3' },
    )

  class FakeClient {
    readonly state: ClientState
    private hook?: (args: QueryArgs) => Promise<object>
    readonly campaign = {
      findMany: async (args: object): Promise<object> => {
        const run = async (): Promise<object> => {
          this.state.calls.push('findMany')
          if (this.state.failAuth) throw authError()
          return [{ datasourceUrl: this.state.datasourceUrl }]
        }
        return this.hook
          ? await this.hook({
              model: 'Campaign',
              operation: 'findMany',
              args,
              query: run,
            })
          : await run()
      },
    }

    constructor(options: { datasourceUrl?: string }) {
      const index = clients.length
      this.state = {
        index,
        datasourceUrl: options.datasourceUrl,
        failAuth: index === 0,
        calls: [],
        disconnectCalls: 0,
      }
      clients.push(this.state)
    }

    $on(eventType: string, callback: QueryHandler) {
      if (eventType === 'query') queryHandlers.push(callback)
      return this
    }
    $connect = () =>
      config.failConnectClientIndex === this.state.index
        ? Promise.reject(new Error('connect failed'))
        : Promise.resolve()
    $disconnect = () => {
      this.state.disconnectCalls += 1
      return Promise.resolve()
    }

    $extends(extension: ExtensionArgs | ExtensionFactory) {
      const resolved =
        typeof extension === 'function'
          ? extension({ $extends: (e) => e })
          : extension
      const hook = resolved.query?.$allOperations
      const extended = {
        $on: (eventType: string, callback: QueryHandler) => {
          if (eventType === 'query') queryHandlers.push(callback)
          return extended
        },
        $connect: () => this.$connect(),
        $disconnect: () => this.$disconnect(),
        $transaction: async (): Promise<object> => {
          this.state.calls.push('$transaction')
          if (this.state.failAuth) throw authError()
          return [{ datasourceUrl: this.state.datasourceUrl }]
        },
        campaign: {
          findMany: (args: object) => {
            const run = async (): Promise<object> => {
              this.state.calls.push('findMany')
              if (this.state.failAuth) throw authError()
              return [{ datasourceUrl: this.state.datasourceUrl }]
            }
            return hook
              ? hook({
                  model: 'Campaign',
                  operation: 'findMany',
                  args,
                  query: run,
                })
              : run()
          },
        },
      }
      return extended
    }
  }

  return { ...actual, PrismaClient: FakeClient }
})

import { PrismaService } from './prisma.service'
import { createPrismaBase } from './util/prisma.util'
import {
  refreshDatabaseCredentials,
  resetDatabaseCredentialStateForTest,
} from './util/databaseCredentials.util'

describe('PrismaService credential refresh', () => {
  beforeEach(() => {
    clients.length = 0
    queryHandlers.length = 0
    config.failConnectClientIndex = -1
    send.mockReset()
    vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(
      (command) =>
        send((command as GetSecretValueCommand).input) as Promise<never>,
    )
    resetDatabaseCredentialStateForTest()
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://gpuser:oldpass@db.internal:5432/gpdb',
    )
    vi.stubEnv('DATABASE_SECRET_ARN', 'arn:aws:secretsmanager:gp-api')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetDatabaseCredentialStateForTest()
    vi.unstubAllEnvs()
  })

  it('omits query params for agent_message queries but keeps them elsewhere', async () => {
    const logger = createMockLogger()
    const service = new PrismaService(logger)
    await service.onModuleInit()
    const handler = queryHandlers[0]
    expect(handler).toBeDefined()
    handler?.({
      query: 'SELECT * FROM "agent_message" WHERE id = $1',
      params: '[private-message]',
      duration: 1,
    })
    expect(logger.debug).toHaveBeenLastCalledWith(
      {
        query: 'SELECT * FROM "agent_message" WHERE id = $1',
        durationMs: 1,
      },
      'Completed SQL Query',
    )
    handler?.({
      query: 'SELECT * FROM "campaign" WHERE id = $1',
      params: '[1]',
      duration: 2,
    })
    expect(logger.debug).toHaveBeenLastCalledWith(
      {
        query: 'SELECT * FROM "campaign" WHERE id = $1',
        params: '[1]',
        durationMs: 2,
      },
      'Completed SQL Query',
    )
    await service.onModuleDestroy()
  })

  it('forces a fresh secret read on P1000 despite the refresh cooldown', async () => {
    send.mockResolvedValueOnce({
      SecretString: JSON.stringify({ DB_PASSWORD: 'oldpass' }),
    })
    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    send.mockResolvedValueOnce({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })

    const service = new PrismaService(createMockLogger())
    await service.onModuleInit()
    const rows = await service.campaign.findMany({})
    expect(rows).toEqual([
      { datasourceUrl: 'postgresql://gpuser:newpass@db.internal:5432/gpdb' },
    ])
    expect(send).toHaveBeenCalledTimes(2)
    await service.onModuleDestroy()
  })

  it('rebuilds the client and retries a read after P1000', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })
    const service = new PrismaService(createMockLogger())
    await service.onModuleInit()

    const rows = await service.campaign.findMany({})
    expect(rows).toEqual([
      { datasourceUrl: 'postgresql://gpuser:newpass@db.internal:5432/gpdb' },
    ])
    expect(clients).toHaveLength(2)
    expect(clients[0]?.datasourceUrl).toContain('oldpass')
    expect(clients[1]?.datasourceUrl).toContain('newpass')
    await service.onModuleDestroy()
  })

  it('rebuilds the client and retries a transaction after P1000', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })
    const service = new PrismaService(createMockLogger())
    await service.onModuleInit()

    const result = await (
      service as unknown as {
        $transaction: (args: never[]) => Promise<object>
      }
    ).$transaction([])
    expect(result).toEqual([
      { datasourceUrl: 'postgresql://gpuser:newpass@db.internal:5432/gpdb' },
    ])
    expect(clients).toHaveLength(2)
    await service.onModuleDestroy()
  })

  it('disconnects the candidate client when a credential rebuild cannot connect', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })
    config.failConnectClientIndex = 1
    const service = new PrismaService(createMockLogger())
    await service.onModuleInit()

    await expect(service.campaign.findMany({})).rejects.toThrow()
    expect(clients).toHaveLength(2)
    expect(clients[1]?.disconnectCalls).toBe(1)
    await service.onModuleDestroy()
  })

  it('resolves BasePrismaService passthrough reads on the rebuilt client', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })
    const prismaService = new PrismaService(createMockLogger())
    await prismaService.onModuleInit()
    class CampaignService extends createPrismaBase('Campaign') {}
    const campaignService = new CampaignService()
    Object.defineProperty(campaignService, '_prisma', {
      value: prismaService,
    })
    Object.defineProperty(campaignService, 'logger', {
      value: createMockLogger(),
    })
    campaignService.onModuleInit()

    expect(await campaignService.findMany({})).toEqual([
      { datasourceUrl: 'postgresql://gpuser:newpass@db.internal:5432/gpdb' },
    ])
    const oldClientCalls = clients[0]?.calls.length ?? 0
    expect(await campaignService.findMany({})).toEqual([
      { datasourceUrl: 'postgresql://gpuser:newpass@db.internal:5432/gpdb' },
    ])
    expect(clients[0]?.calls).toHaveLength(oldClientCalls)
    await prismaService.onModuleDestroy()
  })

  it('keeps $transaction spyable on the service proxy', async () => {
    const service = new PrismaService(createMockLogger())
    await service.onModuleInit()
    const spy = vi.spyOn(service, '$transaction')
    spy.mockResolvedValue(['stubbed'] as never)

    const result = await (
      service as unknown as {
        $transaction: (args: never[]) => Promise<object>
      }
    ).$transaction([])
    expect(result).toEqual(['stubbed'])
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
    await service.onModuleDestroy()
  })
})
