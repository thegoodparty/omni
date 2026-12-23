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
  datasourceUrl?: string
  failAuth: boolean
  calls: string[]
}

const { send, clients } = vi.hoisted(() => ({
  send: vi.fn(),
  clients: [] as ClientState[],
}))

vi.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    send(command: { input: { SecretId: string } }) {
      return send(command.input)
    }
  },
  GetSecretValueCommand: class {
    input: { SecretId: string }
    constructor(input: { SecretId: string }) {
      this.input = input
    }
  },
}))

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
      this.state = {
        datasourceUrl: options.datasourceUrl,
        failAuth: clients.length === 0,
        calls: [],
      }
      clients.push(this.state)
    }

    $on() {
      return this
    }
    $connect = () => Promise.resolve()
    $disconnect = () => Promise.resolve()

    $extends(extension: ExtensionArgs | ExtensionFactory) {
      const resolved =
        typeof extension === 'function'
          ? extension({ $extends: (e) => e })
          : extension
      const hook = resolved.query?.$allOperations
      const extended = {
        $on: () => extended,
        $connect: () => this.$connect(),
        $disconnect: () => this.$disconnect(),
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
import { resetDatabaseCredentialStateForTest } from './util/databaseCredentials.util'

describe('PrismaService credential refresh', () => {
  beforeEach(() => {
    clients.length = 0
    send.mockReset()
    resetDatabaseCredentialStateForTest()
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://gpuser:oldpass@db.internal:5432/gpdb',
    )
    vi.stubEnv('DATABASE_SECRET_ARN', 'arn:aws:secretsmanager:gp-api')
  })

  afterEach(() => {
    resetDatabaseCredentialStateForTest()
    vi.unstubAllEnvs()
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
})
