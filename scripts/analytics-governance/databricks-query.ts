import { DBSQLClient } from '@databricks/sql'

export type QueryValue = string | number | boolean | null | undefined
export type QueryRow = Record<string, QueryValue>

export type RunQuery = (sql: string) => Promise<QueryRow[]>

const STATEMENT_TIMEOUT_SECONDS = 300
const SOCKET_TIMEOUT_MS = 300_000
const EXCHANGE_TIMEOUT_MS = 15_000
const GITHUB_OIDC_TIMEOUT_MS = 10_000

const bareHostname = (host: string | undefined): string => {
  if (!host) {
    throw new Error(
      'Databricks host is not set (DATABRICKS_SERVER_HOSTNAME or DATABRICKS_HOST).',
    )
  }
  return host.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

const requireEnv = (name: string, why: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required ${why}.`)
  return value
}

type DatabricksAuth =
  | { authType: 'databricks-oauth'; oauthClientId: string; oauthClientSecret: string }
  | { authType: 'access-token'; token: string }

const githubOidcSubjectToken = async (audience: string): Promise<string> => {
  const url = requireEnv(
    'ACTIONS_ID_TOKEN_REQUEST_URL',
    'for DATABRICKS_AUTH_TYPE=github-oidc (only present inside a GitHub Actions run)',
  )
  const requestToken = requireEnv(
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
    'for DATABRICKS_AUTH_TYPE=github-oidc (only present inside a GitHub Actions run)',
  )
  const target = new URL(url)
  target.searchParams.set('audience', audience)
  const response = await fetch(target, {
    headers: { Authorization: `Bearer ${requestToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(GITHUB_OIDC_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(
      `GitHub OIDC token request failed (${response.status} ${response.statusText}).`,
    )
  }
  const body = (await response.json()) as { value?: string }
  if (!body.value) throw new Error('GitHub OIDC token response carried no value.')
  return body.value
}

// Mirrors what the Databricks SDK does for DATABRICKS_AUTH_TYPE=github-oidc: trade the
// GitHub Actions workload token for a workspace access token at the federation
// endpoint. The federation policy on the service principal pins
// repo:thegoodparty/omni:ref:refs/heads/main, so no secret exists on either side.
const exchangeOidcToken = async (
  host: string,
  clientId: string,
  subjectToken: string,
): Promise<{ token: string; expiresAt: number }> => {
  const response = await fetch(`https://${host}/oidc/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token: subjectToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      scope: 'all-apis',
    }),
    signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(
      `Databricks OIDC token exchange failed (${response.status} ${response.statusText}).`,
    )
  }
  const body = (await response.json()) as {
    access_token?: string
    expires_in?: number
  }
  if (!body.access_token) {
    throw new Error('Databricks OIDC token exchange returned no access_token.')
  }
  return {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  }
}

// Keyed on the identity and audience that minted it: a token exchanged for one
// service principal or audience is not valid for another, so a single module-level
// slot would hand back the wrong one the moment either changes.
const oidcTokens = new Map<string, { token: string; expiresAt: number }>()

const oidcAccessToken = async (host: string, clientId: string) => {
  const audience = process.env.DATABRICKS_TOKEN_AUDIENCE || clientId
  const cacheKey = `${host}|${clientId}|${audience}`
  const cached = oidcTokens.get(cacheKey)
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token
  const subjectToken = await githubOidcSubjectToken(audience)
  const exchanged = await exchangeOidcToken(host, clientId, subjectToken)
  oidcTokens.set(cacheKey, exchanged)
  return exchanged.token
}

// Explicit DATABRICKS_AUTH_TYPE wins, matching the SDK's precedence. The governance
// cron sets github-oidc and has no client secret at all, so defaulting to M2M first
// would work locally and fail every scheduled run.
export const resolveDatabricksAuth = async (
  host: string,
): Promise<DatabricksAuth> => {
  const authType = process.env.DATABRICKS_AUTH_TYPE
  if (authType === 'github-oidc') {
    const servicePrincipalId = requireEnv(
      'DATABRICKS_CLIENT_ID',
      'as the service-principal client id for github-oidc federation',
    )
    return {
      authType: 'access-token',
      token: await oidcAccessToken(host, servicePrincipalId),
    }
  }
  const clientId = process.env.DATABRICKS_CLIENT_ID
  const clientSecret = process.env.DATABRICKS_CLIENT_SECRET
  if (clientId && clientSecret) {
    return {
      authType: 'databricks-oauth',
      oauthClientId: clientId,
      oauthClientSecret: clientSecret,
    }
  }
  const apiKey = process.env.DATABRICKS_API_KEY
  if (apiKey) return { authType: 'access-token', token: apiKey }
  throw new Error(
    'No Databricks credential: set DATABRICKS_AUTH_TYPE=github-oidc (CI), ' +
      'DATABRICKS_CLIENT_ID + DATABRICKS_CLIENT_SECRET (OAuth M2M), or ' +
      'DATABRICKS_API_KEY (PAT).',
  )
}

const asRow = (value: object): QueryRow => ({ ...value })

export const runQuery = async (
  sql: string,
  options: { statementTimeoutSeconds?: number } = {},
): Promise<QueryRow[]> => {
  const host = bareHostname(
    process.env.DATABRICKS_SERVER_HOSTNAME ||
      process.env.DATABRICKS_HOST,
  )
  const path = requireEnv(
    'DATABRICKS_HTTP_PATH',
    'with the warehouse path (/sql/1.0/warehouses/<id>)',
  )
  const auth = await resolveDatabricksAuth(host)

  const client = new DBSQLClient()
  await client.connect({
    host,
    path,
    socketTimeout: SOCKET_TIMEOUT_MS,
    retryMaxAttempts: 3,
    ...auth,
  })
  let session: Awaited<ReturnType<typeof client.openSession>> | undefined
  try {
    session = await client.openSession()
    const operation = await session.executeStatement(sql, {
      queryTimeout: options.statementTimeoutSeconds ?? STATEMENT_TIMEOUT_SECONDS,
    })
    const rows = await operation.fetchAll()
    return rows.map(asRow)
  } finally {
    await session?.close()
    await client.close()
  }
}
