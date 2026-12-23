import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager'
import { Prisma } from '@/generated/prisma'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { send } = vi.hoisted(() => ({ send: vi.fn() }))

import {
  CredentialLogger,
  databaseConnectionOptions,
  getDatabasePassword,
  isDatabaseAuthError,
  isRetryableDatabaseRead,
  refreshDatabaseCredentials,
  resetDatabaseCredentialStateForTest,
} from './databaseCredentials.util'

const DATABASE_URL =
  'postgresql://gpuser:oldpass@db.internal:5432/gpdb?connection_limit=20'
const ELECTION_URL =
  'postgresql://euser:oldpass@election.internal:5432/election'

describe('database credentials', () => {
  beforeEach(() => {
    resetDatabaseCredentialStateForTest()
    send.mockReset()
    vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(
      (command) =>
        send((command as GetSecretValueCommand).input) as Promise<never>,
    )
    vi.stubEnv('DATABASE_URL', DATABASE_URL)
    vi.stubEnv('ELECTION_DATABASE_URL', ELECTION_URL)
    vi.stubEnv('DATABASE_SECRET_ARN', 'arn:aws:secretsmanager:gp-api')
    vi.stubEnv('DB_PASSWORD', 'oldpass')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetDatabaseCredentialStateForTest()
    vi.unstubAllEnvs()
  })

  it('does nothing when the task has no database secret ARN', async () => {
    vi.stubEnv('DATABASE_SECRET_ARN', '')
    await expect(refreshDatabaseCredentials()).resolves.toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('re-reads the secret and updates the connection credentials', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({
        DB_PASSWORD: 'newpass',
        ELECTION_DATABASE_URL:
          'postgresql://euser:newpass@election.internal:5432/election',
      }),
    })

    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    expect(send).toHaveBeenCalledWith({
      SecretId: 'arn:aws:secretsmanager:gp-api',
    })
    expect(getDatabasePassword()).toBe('newpass')
    expect(process.env.DATABASE_URL).toBe(
      'postgresql://gpuser:newpass@db.internal:5432/gpdb?connection_limit=20',
    )
    expect(process.env.ELECTION_DATABASE_URL).toBe(
      'postgresql://euser:newpass@election.internal:5432/election',
    )
  })

  it('bypasses the cooldown when an auth failure forces a fetch', async () => {
    send
      .mockResolvedValueOnce({
        SecretString: JSON.stringify({ DB_PASSWORD: 'stale-pass' }),
      })
      .mockResolvedValueOnce({
        SecretString: JSON.stringify({ DB_PASSWORD: 'rotated-pass' }),
      })

    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    expect(send).toHaveBeenCalledTimes(1)

    await expect(
      refreshDatabaseCredentials(undefined, { force: true }),
    ).resolves.toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(getDatabasePassword()).toBe('rotated-pass')
  })

  it('backs off forced refreshes when the fetched credential has not changed', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'oldpass' }),
    })

    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    await expect(
      refreshDatabaseCredentials(undefined, { force: true }),
    ).resolves.toBe(true)
    expect(send).toHaveBeenCalledTimes(2)

    await expect(
      refreshDatabaseCredentials(undefined, { force: true }),
    ).resolves.toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('keeps percent characters in passwords intact', async () => {
    vi.stubEnv('DB_PASSWORD', 'a%41')
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://gpuser:a%41@db.internal:5432/gpdb?connection_limit=20',
    )
    expect(getDatabasePassword()).toBe('a%41')
    expect(databaseConnectionOptions().password()).toBe('a%41')
    expect(() => databaseConnectionOptions()).not.toThrow()

    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: '50%x' }),
    })
    await expect(refreshDatabaseCredentials()).resolves.toBe(true)
    expect(getDatabasePassword()).toBe('50%x')
    const rotatedUrl = new URL(process.env.DATABASE_URL ?? '')
    expect(decodeURIComponent(rotatedUrl.password)).toBe('50%x')
  })

  it('shares one fetch between concurrent auth failures', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })

    const results = await Promise.all([
      refreshDatabaseCredentials(),
      refreshDatabaseCredentials(),
    ])
    expect(results).toEqual([true, true])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reports failure without throwing when the secret read fails', async () => {
    send.mockRejectedValue(new Error('AccessDenied'))
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as CredentialLogger

    await expect(refreshDatabaseCredentials(logger)).resolves.toBe(false)
    expect(logger.error).toHaveBeenCalled()
    expect(process.env.DATABASE_URL).toBe(DATABASE_URL)
  })

  it('builds pg connection options whose password follows a refresh', async () => {
    send.mockResolvedValue({
      SecretString: JSON.stringify({ DB_PASSWORD: 'newpass' }),
    })
    const options = databaseConnectionOptions()
    expect(options).toMatchObject({
      host: 'db.internal',
      port: 5432,
      database: 'gpdb',
      user: 'gpuser',
    })
    expect(options.password()).toBe('oldpass')
    await refreshDatabaseCredentials()
    expect(options.password()).toBe('newpass')
  })

  it('recognises Prisma P1000 and Postgres authentication failures', () => {
    expect(
      isDatabaseAuthError(
        new Prisma.PrismaClientKnownRequestError('auth failed', {
          code: 'P1000',
          clientVersion: '6.19.3',
        }),
      ),
    ).toBe(true)
    expect(
      isDatabaseAuthError(
        new Error('password authentication failed for user "gpuser"'),
      ),
    ).toBe(true)
    expect(isDatabaseAuthError(new Error('deadlock detected'))).toBe(false)
  })

  it('retries reads and not writes after an auth failure', () => {
    expect(isRetryableDatabaseRead('findMany')).toBe(true)
    expect(isRetryableDatabaseRead('findUnique')).toBe(true)
    expect(isRetryableDatabaseRead('create')).toBe(false)
    expect(isRetryableDatabaseRead('updateMany')).toBe(false)
  })
})
