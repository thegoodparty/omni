import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@/generated/election-prisma'
import { ElectionDbService } from './electionDb.service'
import { resetDatabaseCredentialStateForTest } from '@/prisma/util/databaseCredentials.util'
import { retryReadOnLockConflict } from './shared/util/retryOnLockConflict.util'

// vi.hoisted, not a plain const: vi.mock is lifted above the imports, so a
// factory closing over a normally-declared binding would read it before
// initialization.
const { connect, disconnect, clientOptions, extend, secretSend } = vi.hoisted(
  () => ({
    extend: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    clientOptions: vi.fn(),
    secretSend: vi.fn(),
  }),
)

// Only PrismaClient is replaced; the real `Prisma` namespace is kept so the
// error classes the service discriminates on are the genuine ones. Touching a
// real socket here would make the suite pay a connect timeout every run and
// leak an undisconnected client.
vi.mock('@/generated/election-prisma', async () => {
  const actual = await vi.importActual<
    typeof import('@/generated/election-prisma')
  >('@/generated/election-prisma')
  return {
    ...actual,
    PrismaClient: class {
      constructor(options: unknown) {
        clientOptions(options)
      }
      $connect = connect
      $disconnect = disconnect
      $on = vi.fn()
      $extends = extend
    },
  }
})

const DB_URL = 'postgresql://u:p@localhost:5432/election'

describe('ElectionDbService', () => {
  let service: ElectionDbService

  afterEach(() => {
    vi.restoreAllMocks()
    resetDatabaseCredentialStateForTest()
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    connect.mockReset()
    connect.mockResolvedValue(undefined)
    disconnect.mockReset()
    clientOptions.mockReset()
    extend.mockReset()
    secretSend.mockReset()
    vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(
      (command) =>
        secretSend((command as GetSecretValueCommand).input) as Promise<never>,
    )
    extend.mockReturnValue({ $disconnect: disconnect })
    vi.stubEnv('ELECTION_DATABASE_URL', DB_URL)
    service = new ElectionDbService()
  })

  it('sheds a saturated pool after 5s rather than queueing for 20s', async () => {
    await service.onModuleInit()
    const options = clientOptions.mock.calls[0]?.[0] as {
      datasources: { db: { url: string } }
    }
    const url = new URL(options.datasources.db.url)
    expect(url.searchParams.get('pool_timeout')).toBe('5')
  })

  it('gives up a lock wait before the 1s deadlock check', async () => {
    await service.onModuleInit()
    const options = clientOptions.mock.calls[0]?.[0] as {
      datasources: { db: { url: string } }
    }
    const url = new URL(options.datasources.db.url)
    expect(url.searchParams.get('options')).toBe('-c lock_timeout=200ms')
  })

  it('keeps options already on the URL', async () => {
    vi.stubEnv('ELECTION_DATABASE_URL', `${DB_URL}?options=-c%20a%3Db`)
    await service.onModuleInit()
    const options = clientOptions.mock.calls[0]?.[0] as {
      datasources: { db: { url: string } }
    }
    const url = new URL(options.datasources.db.url)
    expect(url.searchParams.get('options')).toBe('-c a=b -c lock_timeout=200ms')
  })

  it('serves reads through the lock-conflict retry extension', async () => {
    await service.onModuleInit()
    expect(extend).toHaveBeenCalledWith(retryReadOnLockConflict)
    await service.instance.$disconnect()
    expect(disconnect).toHaveBeenCalled()
  })

  it('throws rather than handing back an uninitialized client', () => {
    expect(() => service.instance).toThrow(/not initialized/)
  })

  it('points at the boot logs rather than blaming the URL outright', () => {
    expect(() => service.instance).toThrow(/boot logs/)
  })

  it('leaves the client unset when the URL is absent', async () => {
    vi.stubEnv('ELECTION_DATABASE_URL', undefined)
    await service.onModuleInit()
    expect(() => service.instance).toThrow(/not initialized/)
  })

  // An unreachable database is transient — Aurora was cold, the next query
  // reconnects — so discarding the client would leave election routes dead
  // for the whole process after one unlucky boot.
  it('keeps the client when the database is merely unreachable', async () => {
    connect.mockRejectedValue(
      new Prisma.PrismaClientInitializationError(
        "Can't reach database server",
        '6.19.3',
        'P1001',
      ),
    )
    await service.onModuleInit()
    expect(() => service.instance).not.toThrow()
  })

  // No error code means a packaging or configuration fault — a missing query
  // engine, an unparseable URL — which no retry can fix. Storing that client
  // is how a missing engine failed 116 E2E tests on specs that touch no
  // election data, each dying on the same opaque engine error rather than
  // the guard's message.
  it('discards the client when it can never work', async () => {
    connect.mockRejectedValue(
      new Prisma.PrismaClientInitializationError(
        'Prisma Client could not locate the Query Engine',
        '6.19.3',
      ),
    )
    await service.onModuleInit()
    expect(() => service.instance).toThrow(/not initialized/)
  })

  it('refreshes the credential and retries a read after P1000', async () => {
    vi.stubEnv('DATABASE_SECRET_ARN', 'arn:aws:secretsmanager:election')
    vi.stubEnv('DATABASE_URL', 'postgresql://gpuser:oldpass@db:5432/gpdb')
    const authError = new Prisma.PrismaClientKnownRequestError(
      'Authentication failed against database server',
      { code: 'P1000', clientVersion: '6.19.3' },
    )
    const firstRace = { findMany: vi.fn().mockRejectedValue(authError) }
    const secondRace = { findMany: vi.fn().mockResolvedValue([{ id: 'r1' }]) }
    extend
      .mockReturnValueOnce({ race: firstRace, $disconnect: disconnect })
      .mockReturnValueOnce({ race: secondRace, $disconnect: disconnect })
    secretSend.mockResolvedValue({
      SecretString: JSON.stringify({
        DB_PASSWORD: 'newpass',
        ELECTION_DATABASE_URL: 'postgresql://u:newpass@election/db',
      }),
    })
    await service.onModuleInit()

    const rows = await service.instance.race.findMany({})
    expect(rows).toEqual([{ id: 'r1' }])
    expect(extend).toHaveBeenCalledTimes(2)
    expect(secondRace.findMany).toHaveBeenCalledWith({})
    expect(clientOptions.mock.calls[1]?.[0]).toMatchObject({
      datasources: { db: { url: expect.stringContaining('u:newpass@') } },
    })
  })

  it('disconnects the candidate client when a rebuild cannot connect', async () => {
    vi.stubEnv('DATABASE_SECRET_ARN', 'arn:aws:secretsmanager:election')
    vi.stubEnv('DATABASE_URL', 'postgresql://gpuser:oldpass@db:5432/gpdb')
    const authError = new Prisma.PrismaClientKnownRequestError(
      'Authentication failed against database server',
      { code: 'P1000', clientVersion: '6.19.3' },
    )
    const firstRace = { findMany: vi.fn().mockRejectedValue(authError) }
    extend.mockReturnValueOnce({ race: firstRace, $disconnect: disconnect })
    secretSend.mockResolvedValue({
      SecretString: JSON.stringify({
        DB_PASSWORD: 'newpass',
        ELECTION_DATABASE_URL: 'postgresql://u:newpass@election/db',
      }),
    })
    await service.onModuleInit()
    connect.mockRejectedValueOnce(authError)

    await expect(service.instance.race.findMany({})).rejects.toThrow()
    expect(disconnect).toHaveBeenCalled()
  })

  it('does not let a failed initialization take down boot', async () => {
    connect.mockRejectedValue(
      new Prisma.PrismaClientInitializationError('nope', '6.19.3'),
    )
    await expect(service.onModuleInit()).resolves.toBeUndefined()
  })
})
