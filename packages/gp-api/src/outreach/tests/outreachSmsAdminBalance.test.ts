import { HttpStatus } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { PeerlyAccountService } from '@/vendors/peerly/services/peerlyAccount.service'

const service = useTestService()
// Clears the machine bearer for one call so the harness's request interceptor
// fills in a real signed-in session token. A literal 'Bearer session' is not a
// verifiable JWT and 401s before M2MOnly runs, so a test written that way still
// passes with the guard removed.
const asRealSession = () => {
  delete service.client.defaults.headers.Authorization
}

const getBalance = vi.fn()

// The balance cache lives on the service instance, which outlives a test,
// and only evicts on expiry, so TTL 0 alone cannot stop an entry written
// under a real TTL from feeding the next test. Each test therefore starts
// on a frozen clock two minutes after the previous one: every entry a
// test leaves behind is already expired when the next sweep runs.
let clock = Date.now()
beforeEach(async () => {
  clock += 2 * 60 * 1000
  vi.useFakeTimers({ toFake: ['Date'], now: clock })
  vi.stubEnv('BALANCE_CACHE_TTL_MS', '0')
  vi.stubEnv('DETAIL_FAILED_RETRY_COOLDOWN_MS', '0')
  getBalance.mockReset().mockResolvedValue({ balance: 808.6, creditLimit: 100 })
  vi.spyOn(
    service.app.get(PeerlyAccountService),
    'getBalance',
  ).mockImplementation(getBalance)

  // The route is M2M-only, so this suite calls as a machine.
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  service.client.defaults.headers.Authorization = 'Bearer mt_test'
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('GET /v1/outreach/admin/sms/balance', () => {
  it('returns the vendor account balance', async () => {
    const res = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.account).toMatchObject({ balance: 808.6, creditLimit: 100 })
    expect(new Date(res.data.account.readAt).getTime()).not.toBeNaN()
  })

  it('reports a negative balance as-is (the vendor extends credit)', async () => {
    getBalance.mockResolvedValue({ balance: -88.396, creditLimit: 1400 })

    const res = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.account).toMatchObject({
      balance: -88.396,
      creditLimit: 1400,
    })
  })

  it('degrades to null when the vendor read fails', async () => {
    getBalance.mockRejectedValue(new Error('peerly down'))

    const res = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ account: null })
  })

  it('serves a cached read within the TTL', async () => {
    vi.stubEnv('BALANCE_CACHE_TTL_MS', '60000')

    const first = await service.client.get('/v1/outreach/admin/sms/balance')
    const second = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(first.status).toBe(HttpStatus.OK)
    expect(second.status).toBe(HttpStatus.OK)
    expect(getBalance).toHaveBeenCalledTimes(1)
  })

  it("does not serve the previous test's cached balance", async () => {
    getBalance.mockResolvedValue({ balance: 12.5, creditLimit: 100 })

    const res = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.account).toMatchObject({ balance: 12.5 })
    expect(getBalance).toHaveBeenCalledTimes(1)
  })

  it('refuses a session user', async () => {
    asRealSession()
    const res = await service.client.get('/v1/outreach/admin/sms/balance')

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
  })
})
