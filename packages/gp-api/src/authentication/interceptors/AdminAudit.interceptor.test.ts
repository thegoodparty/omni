import { CallHandler, ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { PinoLogger } from 'nestjs-pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { AdminAuditInterceptor } from './AdminAudit.interceptor'

type RequestOverrides = {
  m2mToken?: { id: string; subject: string; source: 'clerk' }
  body?: unknown
  query?: unknown
}

const buildContext = (overrides: RequestOverrides): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'DELETE',
        url: '/v1/admin/users/7',
        ip: '203.0.113.9',
        headers: { 'user-agent': 'vitest' },
        body: { reason: 'cleanup' },
        ...overrides,
      }),
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  }) as unknown as ExecutionContext

const nextHandler = (): CallHandler => ({ handle: vi.fn() })

describe('AdminAuditInterceptor', () => {
  let logger: PinoLogger
  let interceptor: AdminAuditInterceptor

  const withGuards = (guards: unknown[]) =>
    new AdminAuditInterceptor(
      {
        getAllAndOverride: vi.fn(),
        getAllAndMerge: vi.fn().mockReturnValue(guards),
      } as unknown as Reflector,
      logger,
    )

  const loggedAudit = () =>
    vi.mocked(logger.info).mock.calls[0]?.[0] as Record<string, unknown>

  const machineToken = {
    id: 'mt_test',
    subject: 'mch_gp_admin',
    source: 'clerk',
  } as const

  beforeEach(() => {
    logger = {
      info: vi.fn(),
      setContext: vi.fn(),
    } as unknown as PinoLogger
    interceptor = withGuards([M2MOnly])
  })

  it('does not log routes with no M2MOnly guard', () => {
    withGuards([]).intercept(
      buildContext({ m2mToken: machineToken }),
      nextHandler(),
    )

    expect(logger.info).not.toHaveBeenCalled()
  })

  it('does not log a route the caller reached with a session', () => {
    interceptor.intercept(buildContext({}), nextHandler())

    expect(logger.info).not.toHaveBeenCalled()
  })

  it('logs the machine on an M2MOnly route', () => {
    interceptor.intercept(
      buildContext({ m2mToken: machineToken }),
      nextHandler(),
    )

    expect(loggedAudit()).toMatchObject({
      timestamp: expect.any(String),
      authSource: 'm2m',
      machineId: 'mch_gp_admin',
      suppliedActorEmail: null,
      endpoint: '/v1/admin/users/7',
      httpMethod: 'DELETE',
      ipAddress: '203.0.113.9',
      userAgent: 'vitest',
      body: { reason: 'cleanup' },
      msg: 'Admin route accessed',
    })
  })

  it('reads a staff member named in the body', () => {
    interceptor.intercept(
      buildContext({
        m2mToken: machineToken,
        body: { actorEmail: 'staff@goodparty.org' },
      }),
      nextHandler(),
    )

    expect(loggedAudit()).toMatchObject({
      suppliedActorEmail: 'staff@goodparty.org',
    })
  })

  it('reads a staff member named in the query string', () => {
    interceptor.intercept(
      buildContext({
        m2mToken: machineToken,
        body: {},
        query: { actorEmail: 'from.query@goodparty.org' },
      }),
      nextHandler(),
    )

    expect(loggedAudit()).toMatchObject({
      suppliedActorEmail: 'from.query@goodparty.org',
    })
  })

  it('prefers the body over the query string', () => {
    interceptor.intercept(
      buildContext({
        m2mToken: machineToken,
        body: { actorEmail: 'body@goodparty.org' },
        query: { actorEmail: 'query@goodparty.org' },
      }),
      nextHandler(),
    )

    expect(loggedAudit()).toMatchObject({
      suppliedActorEmail: 'body@goodparty.org',
    })
  })

  it('always calls the next handler', () => {
    const next = nextHandler()

    interceptor.intercept(buildContext({ m2mToken: machineToken }), next)

    expect(next.handle).toHaveBeenCalledOnce()
  })
})
