import { HttpService } from '@nestjs/axios'
import { JwtService } from '@nestjs/jwt'
import { Test } from '@nestjs/testing'
import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios'
import { addDays, addMinutes, getUnixTime } from 'date-fns'
import { PinoLogger } from 'nestjs-pino'
import { Observable, defer, of, throwError } from 'rxjs'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PeerlyHttpService } from './peerlyHttp.service'

const ok = <T>(data: T): AxiosResponse<T> =>
  ({
    data,
    status: 200,
    statusText: 'ok',
    headers: {},
    config: {} as AxiosResponse['config'],
  }) as AxiosResponse<T>

const httpError = (status: number): AxiosError => {
  const config = { url: '/token-auth', headers: new AxiosHeaders() }
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_RESPONSE',
    config as AxiosError['config'],
    null,
    {
      data: '',
      status,
      statusText: 'Bad Gateway',
      headers: {},
      config: config as AxiosResponse['config'],
    },
  )
}

const authBody = { token: 'test-token', user: {}, root_accounts: [] }

describe('PeerlyHttpService retries', () => {
  let peerlyHttp: PeerlyHttpService
  let attempts: number
  const mockHttp = { request: vi.fn(), post: vi.fn() }

  beforeEach(async () => {
    attempts = 0
    mockHttp.post.mockReturnValue(of({ data: authBody }))
    // defer re-runs on every resubscribe, which is what an rxjs retry does,
    // so it counts attempts rather than calls to request().
    mockHttp.request.mockReturnValue(
      defer(() => {
        attempts += 1
        return throwError(
          () => new AxiosError('timeout exceeded', AxiosError.ECONNABORTED),
        )
      }),
    )

    const module = await Test.createTestingModule({
      providers: [
        PeerlyHttpService,
        { provide: PinoLogger, useValue: createMockLogger() },
        { provide: HttpService, useValue: mockHttp },
        {
          provide: JwtService,
          useValue: {
            decode: () => ({ exp: getUnixTime(addDays(new Date(), 1)) }),
          },
        },
      ],
    }).compile()
    peerlyHttp = module.get(PeerlyHttpService)
  })

  it('retries a timed-out call by default', async () => {
    await expect(peerlyHttp.get('/slow')).rejects.toBeInstanceOf(AxiosError)
    expect(attempts).toBe(4)
  })

  it('makes exactly one attempt when the caller turns retries off', async () => {
    await expect(
      peerlyHttp.get('/slow', { timeout: 180000 }, { retry: false }),
    ).rejects.toBeInstanceOf(AxiosError)
    expect(attempts).toBe(1)
    expect(mockHttp.request).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 180000 }),
    )
  })
})

describe('PeerlyHttpService token renewal', () => {
  let peerlyHttp: PeerlyHttpService
  let logger: PinoLogger
  let expiresAt: number
  let renewalAttempts: number
  let respondToRenewal: () => Observable<AxiosResponse<unknown>>
  const mockHttp = { request: vi.fn(), post: vi.fn() }

  const renewals = () => renewalAttempts

  beforeEach(async () => {
    renewalAttempts = 0
    expiresAt = getUnixTime(addDays(new Date(), 1))
    respondToRenewal = () => of(ok(authBody))
    logger = createMockLogger()

    // The login is retried by resubscribing, so the attempt count (and the
    // per-attempt outcome) has to live inside defer, not in post() itself.
    mockHttp.post.mockImplementation(() =>
      defer(() => {
        renewalAttempts += 1
        return respondToRenewal()
      }),
    )
    mockHttp.request.mockReturnValue(of(ok({ id: 1 })))

    const module = await Test.createTestingModule({
      providers: [
        PeerlyHttpService,
        { provide: PinoLogger, useValue: logger },
        { provide: HttpService, useValue: mockHttp },
        {
          provide: JwtService,
          useValue: { decode: () => ({ exp: expiresAt }) },
        },
      ],
    }).compile()
    peerlyHttp = module.get(PeerlyHttpService)
  })

  const failRenewals = () => {
    respondToRenewal = () => throwError(() => httpError(502))
  }

  const sentAuthorization = () => {
    const [config] = mockHttp.request.mock.calls[0] as [
      { headers: { Authorization: string } },
    ]
    return config.headers.Authorization
  }

  it('retries a 502 on token-auth and renews on a later attempt', async () => {
    respondToRenewal = () =>
      renewalAttempts < 3 ? throwError(() => httpError(502)) : of(ok(authBody))

    await peerlyHttp.authenticate()

    expect(renewals()).toBe(3)
    await peerlyHttp.get('/anything')
    expect(sentAuthorization()).toBe('JWT test-token')
  })

  it('gives the token-auth call a finite timeout', async () => {
    await peerlyHttp.authenticate()

    expect(mockHttp.post).toHaveBeenCalledWith(
      expect.stringContaining('/token-auth'),
      expect.objectContaining({ email: expect.any(String) }),
      expect.objectContaining({ timeout: peerlyHttp.httpTimeoutMs }),
    )
    expect(peerlyHttp.httpTimeoutMs).toBeGreaterThan(0)
  })

  it('does not retry a rejected login', async () => {
    respondToRenewal = () => throwError(() => httpError(401))

    await expect(peerlyHttp.authenticate()).rejects.toThrow(
      'Peerly token renewal failed',
    )
    expect(renewals()).toBe(1)
  })

  it('throws when a refresh fails and no token is cached', async () => {
    failRenewals()

    await expect(peerlyHttp.get('/anything')).rejects.toThrow(
      'Peerly token renewal failed',
    )
    expect(renewals()).toBe(4)
    expect(mockHttp.request).not.toHaveBeenCalled()
  })

  it('serves the cached token when a refresh fails near expiry', async () => {
    expiresAt = getUnixTime(addMinutes(new Date(), 4))
    await peerlyHttp.authenticate()
    failRenewals()

    await peerlyHttp.get('/anything')

    expect(sentAuthorization()).toBe('JWT test-token')
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
      'Peerly token renewal failed; using the cached token until it expires',
    )
  })

  it('serves the cached token without renewing outside the renewal window', async () => {
    await peerlyHttp.authenticate()

    await peerlyHttp.get('/anything')

    expect(sentAuthorization()).toBe('JWT test-token')
    expect(renewals()).toBe(1)
  })

  it('logs an ordinary renewal', async () => {
    await peerlyHttp.authenticate()

    expect(logger.debug).toHaveBeenCalledWith(
      'Successfully renewed Peerly token',
    )
  })
})

describe('PeerlyHttpService request logging', () => {
  it('never logs a password from the request body', async () => {
    const logger = createMockLogger()
    const mockHttp = {
      request: vi.fn().mockReturnValue(of(ok({ id: 'a@1' }))),
      post: vi.fn().mockReturnValue(of(ok(authBody))),
    }
    const module = await Test.createTestingModule({
      providers: [
        PeerlyHttpService,
        { provide: PinoLogger, useValue: logger },
        { provide: HttpService, useValue: mockHttp },
        {
          provide: JwtService,
          useValue: {
            decode: () => ({ exp: getUnixTime(addDays(new Date(), 1)) }),
          },
        },
      ],
    }).compile()
    const peerlyHttp = module.get(PeerlyHttpService)

    await peerlyHttp.post('/1to1/agents', {
      email: 'jane@example.com',
      password: 'super-secret-password',
    })

    const logged = JSON.stringify(vi.mocked(logger.debug).mock.calls)
    expect(logged).toContain('jane@example.com')
    expect(logged).not.toContain('super-secret-password')
    expect(mockHttp.request).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ password: 'super-secret-password' }),
      }),
    )
  })
})
