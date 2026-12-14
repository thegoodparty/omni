import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import axios from 'axios'
import type { CreateTestUserOptions, TestUser } from '@goodparty_org/test-users'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { forgetResolvedApiRoots } from './apiRoot'
import { createPreviewContext } from './previewContext'

// A loopback server standing in for a PR's gp-api preview: `/v1` at its root,
// the readiness page the API root is resolved from, and one org-scoped route.
type RecordedRequest = {
  url: string
  headers: Record<string, string | string[] | undefined>
}

const startPreview = async (): Promise<{
  server: Server
  baseUrl: string
  requests: RecordedRequest[]
}> => {
  const requests: RecordedRequest[] = []
  const server = createServer((request, response) => {
    requests.push({ url: request.url ?? '', headers: request.headers })
    if (request.url === '/v1/version') {
      response.writeHead(200).end('ok')
      return
    }
    if (request.url === '/v1/campaigns/mine') {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ id: 7 }))
      return
    }
    response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}`, requests }
}

const fakeUser = (apiRoot: string, id: number): TestUser => ({
  user: {
    id,
    firstName: 'Test',
    lastName: 'User',
    email: `test-${id}+clerk_test@test.goodparty.org`,
    name: 'Test User',
    zip: '82001',
    phone: '2015550100',
    password: 'p',
  },
  token: `token-${id}`,
  client: axios.create({
    baseURL: apiRoot,
    headers: { common: { Authorization: `Bearer token-${id}` } },
  }),
  clerkUserId: `clerk-${id}`,
  sessionId: `session-${id}`,
  tokenExpiresAt: Date.now() + 60 * 60 * 1_000,
  orgSlug: `eo-${id}`,
  electedOfficeId: `${id}`,
})

// Each call returns a new identity, as createTestUser does.
const fakeProvisioner = () => {
  const calls: CreateTestUserOptions[] = []
  const provisionUser = async (options: CreateTestUserOptions) => {
    calls.push(options)
    return fakeUser(options.apiRoot ?? '', calls.length)
  }
  return { calls, provisionUser }
}

const SECRET = 'sk_test_not_a_real_key'

describe('createPreviewContext', () => {
  let preview: Awaited<ReturnType<typeof startPreview>>

  beforeAll(async () => {
    forgetResolvedApiRoots()
    preview = await startPreview()
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => preview.server.close(() => resolve()))
  })

  it('signs a new test user in to the preview, scoped to its org', async () => {
    const { calls, provisionUser } = fakeProvisioner()
    const annotate = vi.fn(async () => {})
    const ctx = await createPreviewContext({
      mode: 'serve',
      annotate,
      profile: { positionName: 'Mayor' },
      env: { JUDGE_CANDIDATE_URL: preview.baseUrl, CLERK_SECRET_KEY: SECRET },
      provisionUser,
    })

    expect(calls).toEqual([
      { product: 'serve', apiRoot: preview.baseUrl, positionName: 'Mayor' },
    ])
    expect(ctx.baseUrl).toBe(preview.baseUrl)
    expect(ctx.org.slug).toBe('eo-1')
    expect(ctx.annotate).toBe(annotate)
    expect(annotate).toHaveBeenCalledWith(
      'preview user: clerk clerk-1, org eo-1',
      'preview-user',
    )

    await expect(ctx.api.get('/v1/campaigns/mine')).resolves.toEqual({ id: 7 })
    const call = preview.requests.find(
      (request) => request.url === '/v1/campaigns/mine',
    )
    expect(call?.headers.authorization).toBe('Bearer token-1')
    expect(call?.headers['x-organization-slug']).toBe('eo-1')
  })

  it('creates a new user on every call, so attempts do not share one', async () => {
    const { calls, provisionUser } = fakeProvisioner()
    const options = {
      mode: 'win' as const,
      annotate: async () => {},
      env: { JUDGE_CANDIDATE_URL: preview.baseUrl, CLERK_SECRET_KEY: SECRET },
      provisionUser,
    }
    const contexts = await Promise.all([
      createPreviewContext(options),
      createPreviewContext(options),
    ])
    expect(calls).toHaveLength(2)
    expect(contexts.map((ctx) => ctx.org.slug).sort()).toEqual(['eo-1', 'eo-2'])
  })

  it.each([
    [
      'the preview URL is not set',
      { CLERK_SECRET_KEY: SECRET },
      'JUDGE_CANDIDATE_URL is not set',
    ],
    [
      'the preview URL is not a URL',
      { JUDGE_CANDIDATE_URL: 'preview', CLERK_SECRET_KEY: SECRET },
      'JUDGE_CANDIDATE_URL is not a URL',
    ],
    [
      'the Clerk key is not set',
      { JUDGE_CANDIDATE_URL: 'https://gp-api-pr-1.example.org' },
      'CLERK_SECRET_KEY is not set',
    ],
    [
      'the Clerk key is blank',
      {
        JUDGE_CANDIDATE_URL: 'https://gp-api-pr-1.example.org',
        CLERK_SECRET_KEY: '',
      },
      'CLERK_SECRET_KEY is not set',
    ],
    [
      'neither is set',
      {},
      'JUDGE_CANDIDATE_URL is not set and CLERK_SECRET_KEY is not set',
    ],
  ])('refuses before provisioning when %s', async (_, env, problem) => {
    const { calls, provisionUser } = fakeProvisioner()
    const attempt = createPreviewContext({
      mode: 'serve',
      annotate: async () => {},
      env,
      provisionUser,
    })
    await expect(attempt).rejects.toThrow(
      `Cannot sign in to the preview: ${problem}.`,
    )
    await expect(attempt).rejects.not.toThrow(SECRET)
    expect(calls).toHaveLength(0)
  })
})
