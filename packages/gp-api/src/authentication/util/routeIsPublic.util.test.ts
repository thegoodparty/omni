import { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { describe, expect, it, vi } from 'vitest'
import { IS_PUBLIC_KEY } from '@/authentication/decorators/PublicAccess.decorator'
import { routeIsPublic } from './routeIsPublic.util'

const context = {
  getHandler: () => ({}),
  getClass: () => ({}),
} as unknown as ExecutionContext

const reflectorFor = (isPublic?: boolean): Reflector =>
  ({
    getAllAndOverride: vi.fn((key: string) =>
      key === IS_PUBLIC_KEY ? isPublic : undefined,
    ),
  }) as unknown as Reflector

describe('routeIsPublic', () => {
  it('is true for a public route', () => {
    expect(routeIsPublic(context, reflectorFor(true))).toBe(true)
  })

  it('is false for a non-public route', () => {
    expect(routeIsPublic(context, reflectorFor(undefined))).toBe(false)
  })

  it('is false for a route that explicitly declares false', () => {
    expect(routeIsPublic(context, reflectorFor(false))).toBe(false)
  })
})
