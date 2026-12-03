import { describe, expect, it, vi } from 'vitest'
import { renewTestUserToken, type TestUser } from './createTestUser'

// Clerk's Backend API, faked at the SDK seam: the session a user is signed in
// on, and the tokens minted from it. Nothing here touches a network, and the
// secret never has to be set.
const { createSession, getToken } = vi.hoisted(() => ({
  createSession: vi.fn(),
  getToken: vi.fn(),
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
    users: { createUser: vi.fn() },
  }),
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
