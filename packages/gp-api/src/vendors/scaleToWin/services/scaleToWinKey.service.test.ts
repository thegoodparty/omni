import { HttpService } from '@nestjs/axios'
import { AxiosResponse } from 'axios'
import { of } from 'rxjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { ScaleToWinHttpService } from './scaleToWinHttp.service'
import { ScaleToWinKeyService } from './scaleToWinKey.service'

const ok = <T>(data: T): AxiosResponse<T> =>
  ({
    data,
    status: 200,
    statusText: 'ok',
    headers: {},
    config: {} as AxiosResponse['config'],
  }) as AxiosResponse<T>

describe('ScaleToWinKeyService', () => {
  let service: ScaleToWinKeyService
  let http: { get: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    http = { get: vi.fn() }
    service = new ScaleToWinKeyService(
      new ScaleToWinHttpService(
        createMockLogger(),
        http as unknown as HttpService,
      ),
    )
  })

  it('reads the key id and scopes from /test-key', async () => {
    http.get.mockReturnValue(
      of(
        ok({
          id: 'key-1',
          scopes: ['campaigns:read'],
          createdAt: '2026-12-01T00:00:00.000Z',
        }),
      ),
    )

    await expect(service.testKey()).resolves.toEqual({
      id: 'key-1',
      scopes: ['campaigns:read'],
    })
    expect(http.get.mock.calls[0]?.[0]).toBe('/test-key')
  })

  it('rejects a response without scopes', async () => {
    http.get.mockReturnValue(of(ok({ id: 'key-1' })))

    await expect(service.testKey()).rejects.toBeInstanceOf(z.ZodError)
  })
})
