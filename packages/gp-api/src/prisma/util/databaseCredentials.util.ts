import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager'
import type { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'
import { requireEnv } from '@/shared/util/env.util'

const SECRET_ARN_ENV = 'DATABASE_SECRET_ARN'
const REFRESH_MIN_INTERVAL_MS = 5_000
export const CREDENTIAL_REFRESH_INTERVAL_MS = 30_000

const SecretSchema = z.object({
  DB_PASSWORD: z.string(),
  ELECTION_DATABASE_URL: z.string().optional(),
})

type DatabaseSecret = z.infer<typeof SecretSchema>

const READ_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
])

export const isRetryableDatabaseRead = (operation: string): boolean =>
  READ_OPERATIONS.has(operation)

export const isDatabaseAuthError = (error: Error): boolean => {
  if ('code' in error && error.code === 'P1000') return true
  if ('errorCode' in error && error.errorCode === 'P1000') return true
  return /authentication failed against database server|password authentication failed for user/i.test(
    error.message,
  )
}

export type CredentialLogger = Pick<PinoLogger, 'info' | 'warn' | 'error'>

let secretsClient: SecretsManagerClient | null = null
let lastRefreshAt = 0
let lastRefreshSucceeded = false
let lastRefreshWasForced = false
let lastForcedRefreshChanged = false
let refreshInFlight: Promise<boolean> | null = null
let refreshInFlightForced = false
let refreshTimer: NodeJS.Timeout | null = null
let refreshedPassword: string | null = null

const getSecretArn = (): string | undefined => process.env[SECRET_ARN_ENV]

const getSecretsClient = (): SecretsManagerClient => {
  if (!secretsClient) {
    secretsClient = new SecretsManagerClient({
      region: process.env.AWS_REGION ?? 'us-west-2',
    })
  }
  return secretsClient
}

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const parseDatabaseUrl = (raw: string) => {
  try {
    const url = new URL(raw)
    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 5432,
      database: safeDecode(url.pathname.replace(/^\//, '')),
      user: safeDecode(url.username),
      password: safeDecode(url.password),
    }
  } catch {
    const match =
      /^postgres(?:ql)?:\/\/([^:@/]*)(?::([^@]*))?@([^:/?]*)(?::(\d+))?\/([^?]*)/.exec(
        raw,
      )
    return {
      host: match?.[3] ?? '',
      port: match?.[4] ? Number(match[4]) : 5432,
      database: safeDecode(match?.[5] ?? ''),
      user: safeDecode(match?.[1] ?? ''),
      password: safeDecode(match?.[2] ?? ''),
    }
  }
}

export const getDatabasePassword = (): string => {
  // The entrypoint and applySecret both keep DB_PASSWORD raw. Reading it first
  // avoids mis-decoding literal percent sequences from DATABASE_URL.
  const envPassword = process.env.DB_PASSWORD
  if (envPassword) return envPassword
  if (refreshedPassword !== null) return refreshedPassword
  const url = process.env.DATABASE_URL
  if (url) {
    return parseDatabaseUrl(url).password
  }
  return requireEnv('DB_PASSWORD')
}

export const getElectionDatabaseUrl = (): string | undefined =>
  process.env.ELECTION_DATABASE_URL

export const databaseConnectionOptions = () => {
  const parsed = parseDatabaseUrl(requireEnv('DATABASE_URL'))
  return {
    host: parsed.host,
    port: parsed.port,
    database: parsed.database,
    user: parsed.user,
    password: () => getDatabasePassword(),
  }
}

const applySecret = (secret: DatabaseSecret): void => {
  const password = secret.DB_PASSWORD
  if (!password) {
    throw new Error('Database secret does not contain DB_PASSWORD')
  }
  refreshedPassword = password
  process.env.DB_PASSWORD = password

  const electionUrl = secret.ELECTION_DATABASE_URL
  if (electionUrl) {
    process.env.ELECTION_DATABASE_URL = electionUrl
  }

  const currentUrl = process.env.DATABASE_URL
  if (currentUrl) {
    const url = new URL(currentUrl)
    url.password = encodeURIComponent(password)
    process.env.DATABASE_URL = url.toString()
  }
}

const fetchAndApplySecret = async (
  arn: string,
  logger?: CredentialLogger,
): Promise<{ succeeded: boolean; changed: boolean }> => {
  try {
    const result = await getSecretsClient().send(
      new GetSecretValueCommand({ SecretId: arn }),
    )
    if (!result.SecretString) {
      throw new Error('Database secret has no string value')
    }
    const parsed = SecretSchema.safeParse(JSON.parse(result.SecretString))
    if (!parsed.success) {
      throw new Error('Database secret lacks a valid DB_PASSWORD')
    }
    const secret = parsed.data
    const nextElectionUrl = secret.ELECTION_DATABASE_URL
    const changed =
      secret.DB_PASSWORD !==
        (refreshedPassword ?? process.env.DB_PASSWORD ?? null) ||
      (nextElectionUrl !== undefined &&
        nextElectionUrl !== process.env.ELECTION_DATABASE_URL)
    applySecret(secret)
    logger?.info('Refreshed database credentials from Secrets Manager')
    return { succeeded: true, changed }
  } catch (err) {
    logger?.error({ err }, 'Failed to refresh database credentials')
    return { succeeded: false, changed: false }
  }
}

export const refreshDatabaseCredentials = async (
  logger?: CredentialLogger,
  options: { force?: boolean } = {},
): Promise<boolean> => {
  const arn = getSecretArn()
  if (!arn) return false
  const force = options.force === true

  for (;;) {
    if (refreshInFlight) {
      if (!force || refreshInFlightForced) return refreshInFlight
      await refreshInFlight
      continue
    }

    const now = Date.now()
    if (now - lastRefreshAt < REFRESH_MIN_INTERVAL_MS) {
      if (!force) return lastRefreshSucceeded
      // A forced refresh may bypass the periodic cooldown once, but back off
      // when the last forced fetch returned the same credential that just
      // failed so an outage cannot rebuild a client per request.
      if (lastRefreshWasForced && !lastForcedRefreshChanged) return false
    }
    lastRefreshAt = now
    lastRefreshWasForced = force
    refreshInFlightForced = force
    refreshInFlight = fetchAndApplySecret(arn, logger)
      .then(({ succeeded, changed }) => {
        lastRefreshSucceeded = succeeded
        lastForcedRefreshChanged = force ? changed : false
        return succeeded
      })
      .finally(() => {
        refreshInFlight = null
        refreshInFlightForced = false
      })
    return refreshInFlight
  }
}

export const startDatabaseCredentialRefresh = (
  logger?: CredentialLogger,
): void => {
  if (!getSecretArn() || refreshTimer) return
  refreshTimer = setInterval(() => {
    void refreshDatabaseCredentials(logger)
  }, CREDENTIAL_REFRESH_INTERVAL_MS)
  refreshTimer.unref()
}

export const stopDatabaseCredentialRefresh = (): void => {
  if (!refreshTimer) return
  clearInterval(refreshTimer)
  refreshTimer = null
}

export const resetDatabaseCredentialStateForTest = (): void => {
  stopDatabaseCredentialRefresh()
  secretsClient = null
  lastRefreshAt = 0
  lastRefreshSucceeded = false
  lastRefreshWasForced = false
  lastForcedRefreshChanged = false
  refreshInFlight = null
  refreshInFlightForced = false
  refreshedPassword = null
}
