import { describe, expect, it, vi } from 'vitest'
import {
  createTestUser,
  renewTestUserToken,
  type TestUser,
} from './createTestUser'

// Clerk's Backend API, faked at the SDK seam: the session a user is signed in
// on, and the tokens minted from it. Nothing here touches a network, and the
// secret never has to be set.
const { createSession, getToken, createUser, apiClient } = vi.hoisted(() => ({
  createSession: vi.fn(),
  getToken: vi.fn(),
  createUser: vi.fn(),
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    defaults: { headers: { common: {} as Record<string, string> } },
  },
}))

vi.mock('./throttle', () => ({
  clerkThrottle: <T>(fn: () => Promise<T>): Promise<T> => fn(),
  throttleRequestsWithRetry:
    () =>
    <T>(fn: () => Promise<T>) =>
      fn(),
}))
vi.mock('./config', () => ({
  requireClerkSecretKey: () => 'sk_test_fake',
  apiUrlFor: () => 'http://api.test/api',
  vercelBypassHeaders: () => ({}),
}))
vi.mock('@clerk/backend', () => ({
  createClerkClient: () => ({
    sessions: { createSession, getToken },
    users: { createUser },
  }),
}))

// gp-api, faked at the client seam: provisioning reads only what it asked
// for, so each route answers with the least the code goes on to read.
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  createApiClient: () => apiClient,
}))

const HOUR_MS = 60 * 60 * 1_000

const fakeUser = (token: string, sessionId: string): TestUser => ({
  user: {
    id: 1,
    firstName: 'Test',
    lastName: 'User',
    email: 'test-1+clerk_test@test.goodparty.org',
    name: 'Test User',
    zip: '82001',
    phone: '2015550100',
    password: 'p',
  },
  token,
  client: {
    defaults: { headers: { common: { Authorization: `Bearer ${token}` } } },
  } as unknown as TestUser['client'],
  clerkUserId: 'clerk-1',
  sessionId,
  tokenExpiresAt: HOUR_MS,
  orgSlug: 'campaign-7',
  campaignId: 7,
})

describe('renewTestUserToken', () => {
  it('mints a fresh token from the session the user already has', async () => {
    createSession.mockReset()
    getToken.mockReset()
    getToken.mockResolvedValue({ jwt: 'renewed-token' })
    const user = fakeUser('stale-token', 'session-1')

    const token = await renewTestUserToken(user, () => 1_000)

    expect(token).toBe('renewed-token')
    // The session is reused, not started again: no second sign-in for the same
    // account, so nothing new for gp-api to provision.
    expect(createSession).not.toHaveBeenCalled()
    expect(getToken.mock.calls[0]?.[0]).toBe('session-1')
    expect(user.token).toBe('renewed-token')
    expect(user.tokenExpiresAt).toBe(1_000 + HOUR_MS)
    expect(user.client.defaults.headers.common.Authorization).toBe(
      'Bearer renewed-token',
    )
  })
})

describe('createTestUser (win)', () => {
  const fakeGp = () => {
    vi.clearAllMocks()
    createUser.mockResolvedValue({ id: 'clerk-1' })
    createSession.mockResolvedValue({ id: 'session-1' })
    getToken.mockResolvedValue({ jwt: 'token-1' })
    apiClient.get.mockImplementation((path: string) =>
      Promise.resolve({
        data:
          path === '/v1/users/me'
            ? {
                id: 1,
                firstName: 'Test',
                lastName: 'User',
                email: 'test-1+clerk_test@test.goodparty.org',
                phone: '2015550100',
              }
            : {
                id: 'race-1',
                brPositionId: 'br-position-1',
                position: { state: 'WY', level: 'city' },
                election: { electionDay: '2026-11-03' },
              },
      }),
    )
    apiClient.post.mockImplementation((path: string) =>
      Promise.resolve({ data: path === '/v1/campaigns' ? { id: 7 } : {} }),
    )
    apiClient.put.mockResolvedValue({ data: {} })
    apiClient.patch.mockResolvedValue({ data: {} })
  }

  it('names the office over the race it binds when given a position name', async () => {
    fakeGp()

    await createTestUser({ product: 'win', positionName: 'City Council' })

    // Only the name: a ballotReadyPositionId in this body would rebind the
    // position, and with it the district the voter tools read.
    expect(apiClient.patch).toHaveBeenCalledExactlyOnceWith(
      '/v1/organizations/campaign-7',
      { customPositionName: 'City Council' },
    )
    expect(apiClient.post.mock.calls[0]?.[1]).toMatchObject({
      ballotReadyPositionId: 'br-position-1',
    })
  })

  it('leaves the race position as the office name by default', async () => {
    fakeGp()

    await createTestUser({ product: 'win' })

    expect(apiClient.patch).not.toHaveBeenCalled()
  })
})
