import { ExecutionContext, HttpException } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResidentMatchRateLimitGuard } from './residentMatchRateLimit.guard'

const ctxForUser = (id: number | undefined): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ user: id === undefined ? undefined : { id } }),
    }),
  }) as unknown as ExecutionContext

describe('ResidentMatchRateLimitGuard', () => {
  let guard: ResidentMatchRateLimitGuard

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T20:00:00Z'))
    guard = new ResidentMatchRateLimitGuard()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows requests within the burst capacity', () => {
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(ctxForUser(7))).toBe(true)
    }
  })

  it('refuses the next request after burst is exhausted', () => {
    for (let i = 0; i < 10; i++) guard.canActivate(ctxForUser(7))
    expect(() => guard.canActivate(ctxForUser(7))).toThrow(HttpException)
  })

  it('refills tokens over time', () => {
    for (let i = 0; i < 10; i++) guard.canActivate(ctxForUser(7))
    vi.advanceTimersByTime(60_000)
    expect(guard.canActivate(ctxForUser(7))).toBe(true)
  })

  // The abuse needs an account, not a network: a household or an office behind
  // one IP must not share a budget.
  it('tracks buckets per account independently', () => {
    for (let i = 0; i < 10; i++) guard.canActivate(ctxForUser(7))
    expect(() => guard.canActivate(ctxForUser(7))).toThrow(HttpException)
    expect(guard.canActivate(ctxForUser(8))).toBe(true)
  })

  // SessionGuard answers 401 before this runs, so this only has to keep the
  // guard from being the thing that lets a sessionless request through free.
  it('meters a request with no session rather than letting it through', () => {
    for (let i = 0; i < 10; i++) guard.canActivate(ctxForUser(undefined))
    expect(() => guard.canActivate(ctxForUser(undefined))).toThrow(
      HttpException,
    )
  })

  it('sweeps idle full buckets after the idle TTL', () => {
    guard.canActivate(ctxForUser(1))
    vi.advanceTimersByTime(6 * 60_000)
    guard.canActivate(ctxForUser(2))

    const buckets = (
      guard as unknown as {
        buckets: Map<string, { tokens: number; lastRefillMs: number }>
      }
    ).buckets
    expect(buckets.has('1')).toBe(false)
    expect(buckets.has('2')).toBe(true)
  })

  it('caps total bucket count under heavy account rotation', () => {
    for (let i = 1; i <= 12_000; i++) {
      guard.canActivate(ctxForUser(i))
    }
    const buckets = (guard as unknown as { buckets: Map<string, unknown> })
      .buckets
    expect(buckets.size).toBeLessThanOrEqual(10_000)
  })
})
