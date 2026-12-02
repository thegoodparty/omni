import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDatabricksAuth, runQuery } from './databricks-query'

const clearEnv = () => {
  for (const name of [
    'DATABRICKS_AUTH_TYPE',
    'DATABRICKS_CLIENT_ID',
    'DATABRICKS_CLIENT_SECRET',
    'DATABRICKS_API_KEY',
    'DATABRICKS_SERVER_HOSTNAME',
    'DATABRICKS_HOST',
    'DATABRICKS_HTTP_PATH',
    'DATABRICKS_TOKEN_AUDIENCE',
    'ACTIONS_ID_TOKEN_REQUEST_URL',
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  ]) {
    vi.stubEnv(name, '')
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('resolveDatabricksAuth', () => {
  it('prefers an explicit github-oidc auth type over M2M', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_AUTH_TYPE', 'github-oidc')
    vi.stubEnv('DATABRICKS_CLIENT_ID', 'sp-id')
    vi.stubEnv('DATABRICKS_CLIENT_SECRET', 'sp-secret')
    vi.stubEnv('DATABRICKS_TOKEN_AUDIENCE', 'https://github.com/thegoodparty')
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://actions.example/token')
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'actions-request-token')

    const urls: string[] = []
    vi.stubGlobal('fetch', async (input: URL | string, init: { body?: unknown }) => {
      const url = String(input)
      urls.push(url)
      if (url.startsWith('https://actions.example/token')) {
        const target = new URL(url)
        expect(target.searchParams.get('audience')).toBe(
          'https://github.com/thegoodparty',
        )
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({ value: 'github-jwt' }),
        }
      }
      const body = new URLSearchParams(String(init.body))
      expect(url).toBe('https://dbc-example.cloud.databricks.com/oidc/v1/token')
      expect(body.get('client_id')).toBe('sp-id')
      expect(body.get('subject_token')).toBe('github-jwt')
      expect(body.get('grant_type')).toBe(
        'urn:ietf:params:oauth:grant-type:token-exchange',
      )
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({ access_token: 'dbx-token', expires_in: 3600 }),
      }
    })

    const auth = await resolveDatabricksAuth('dbc-example.cloud.databricks.com')
    expect(auth).toEqual({ authType: 'access-token', token: 'dbx-token' })
    expect(urls).toHaveLength(2)
  })

  it('uses OAuth M2M when client credentials are present and no auth type is set', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_CLIENT_ID', 'sp-id')
    vi.stubEnv('DATABRICKS_CLIENT_SECRET', 'sp-secret')
    expect(await resolveDatabricksAuth('host')).toEqual({
      authType: 'databricks-oauth',
      oauthClientId: 'sp-id',
      oauthClientSecret: 'sp-secret',
    })
  })

  it('falls back to a PAT', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_API_KEY', 'pat')
    expect(await resolveDatabricksAuth('host')).toEqual({
      authType: 'access-token',
      token: 'pat',
    })
  })

  it('names every supported credential when none is set', async () => {
    clearEnv()
    await expect(resolveDatabricksAuth('host')).rejects.toThrow(
      /github-oidc[\s\S]*OAuth M2M[\s\S]*PAT/,
    )
  })

  it('demands the Actions token request when github-oidc is unavailable', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_AUTH_TYPE', 'github-oidc')
    vi.stubEnv('DATABRICKS_CLIENT_ID', 'sp-id')
    await expect(resolveDatabricksAuth('host')).rejects.toThrow(
      /ACTIONS_ID_TOKEN_REQUEST_URL/,
    )
  })
})

describe('runQuery', () => {
  it('refuses to run without a host', async () => {
    clearEnv()
    await expect(runQuery('select 1')).rejects.toThrow(/Databricks host/)
  })

  it('refuses to run without a warehouse path', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_HOST', 'https://dbc-example.cloud.databricks.com')
    await expect(runQuery('select 1')).rejects.toThrow(/DATABRICKS_HTTP_PATH/)
  })

  it('refuses to run without a usable credential', async () => {
    clearEnv()
    vi.stubEnv('DATABRICKS_HOST', 'https://dbc-example.cloud.databricks.com')
    vi.stubEnv('DATABRICKS_HTTP_PATH', '/sql/1.0/warehouses/abc')
    await expect(runQuery('select 1')).rejects.toThrow(/No Databricks credential/)
  })
})
