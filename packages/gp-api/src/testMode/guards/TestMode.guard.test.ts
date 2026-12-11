import { IncomingRequest } from '@/authentication/authentication.types'
import {
  appEnvOverrides,
  useAppEnvOverrides,
} from '@/shared/test-utils/appEnvOverrides'
import { ExecutionContext, ForbiddenException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { User } from '../../generated/prisma'
import { canUseTestMode, TestModeGuard } from './TestMode.guard'

const staff = { id: 1, email: 'staff@goodparty.org' } as User

useAppEnvOverrides({ IS_NON_PROD_DEPLOY: true })

const contextFor = (req: Partial<IncomingRequest>): ExecutionContext =>
  ({
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext

describe('TestModeGuard', () => {
  const guard = new TestModeGuard()

  it('admits an internal session user', () => {
    expect(guard.canActivate(contextFor({ user: staff }))).toBe(true)
  })

  it('refuses a non-internal email', () => {
    const user = { ...staff, email: 'candidate@example.com' } as User
    expect(() => guard.canActivate(contextFor({ user }))).toThrow(
      ForbiddenException,
    )
  })

  it('refuses an impersonating admin even when the target is internal', () => {
    const user = { ...staff, impersonating: true }
    const actorUser = { id: 2, email: 'admin@goodparty.org' } as User
    expect(() => guard.canActivate(contextFor({ user, actorUser }))).toThrow(
      ForbiddenException,
    )
  })

  it('refuses an M2M token, which carries no session user', () => {
    expect(() =>
      guard.canActivate(
        contextFor({ m2mToken: {} as IncomingRequest['m2mToken'] }),
      ),
    ).toThrow(ForbiddenException)
  })

  it('refuses an internal session user on a prod deploy', () => {
    appEnvOverrides.IS_NON_PROD_DEPLOY = false
    expect(() => guard.canActivate(contextFor({ user: staff }))).toThrow(
      ForbiddenException,
    )
  })

  it('refuses an agent token', () => {
    expect(() =>
      guard.canActivate(contextFor({ user: staff, agentToken: true })),
    ).toThrow(ForbiddenException)
  })
})

describe('canUseTestMode', () => {
  it('allows an internal session user', () => {
    expect(canUseTestMode({ user: staff } as IncomingRequest)).toBe(true)
  })

  it('denies an impersonation of an internal account', () => {
    const user = { ...staff, impersonating: true }
    expect(canUseTestMode({ user } as IncomingRequest)).toBe(false)
  })

  it('denies a request with an actor user', () => {
    const actorUser = { id: 2, email: 'admin@goodparty.org' } as User
    expect(canUseTestMode({ user: staff, actorUser } as IncomingRequest)).toBe(
      false,
    )
  })

  it('denies a request with no session user', () => {
    expect(canUseTestMode({} as IncomingRequest)).toBe(false)
  })
})
