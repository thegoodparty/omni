import { HttpService } from '@nestjs/axios'
import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios'
import FormData from 'form-data'
import { of, throwError } from 'rxjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { CallhubHttpService } from './callhubHttp.service'

const axiosError = (status: number): AxiosError => {
  const config = { url: '/x', headers: new AxiosHeaders() }
  const response = {
    data: { detail: 'boom' },
    status,
    statusText: 'err',
    headers: {},
    config: config as AxiosResponse['config'],
  } as AxiosResponse
  return new AxiosError(
    'failed',
    'ERR',
    config as AxiosError['config'],
    {},
    response,
  )
}

const ok = <T>(data: T): AxiosResponse<T> =>
  ({
    data,
    status: 200,
    statusText: 'ok',
    headers: {},
    config: {} as AxiosResponse['config'],
  }) as AxiosResponse<T>

describe('CallhubHttpService', () => {
  let service: CallhubHttpService
  let http: {
    get: ReturnType<typeof vi.fn>
    post: ReturnType<typeof vi.fn>
    put: ReturnType<typeof vi.fn>
    patch: ReturnType<typeof vi.fn>
  }

  beforeEach(() => {
    http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() }
    service = new CallhubHttpService(
      createMockLogger(),
      http as unknown as HttpService,
    )
  })

  afterEach(() => vi.useRealTimers())

  it('does not retry a POST on a 5xx', async () => {
    // A write may have already executed; retrying could double a charge.
    http.post.mockReturnValue(throwError(() => axiosError(500)))

    await expect(service.post('/v1/numbers/rent/', {})).rejects.toBeInstanceOf(
      AxiosError,
    )
    expect(http.post).toHaveBeenCalledTimes(1)
  })

  it('does not retry a POST carrying a consumed multipart stream', async () => {
    // FormData is a one-shot stream; a retry would send an empty body.
    const form = new FormData()
    form.append('file', Buffer.from('x'), { filename: 'a.wav' })
    http.post.mockReturnValue(throwError(() => axiosError(429)))

    await expect(
      service.post('/v1/media/upload/', form),
    ).rejects.toBeInstanceOf(AxiosError)
    expect(http.post).toHaveBeenCalledTimes(1)
  })

  it('retries a POST on a 429 throttle, then succeeds', async () => {
    vi.useFakeTimers()
    http.post
      .mockReturnValueOnce(throwError(() => axiosError(429)))
      .mockReturnValueOnce(of(ok({ ok: true })))

    const result = service.post('/v1/numbers/rent/', {})
    await vi.runAllTimersAsync()

    await expect(result).resolves.toEqual({ ok: true })
    expect(http.post).toHaveBeenCalledTimes(2)
  })

  it('retries an idempotent GET on a 5xx, then succeeds', async () => {
    vi.useFakeTimers()
    http.get
      .mockReturnValueOnce(throwError(() => axiosError(503)))
      .mockReturnValueOnce(of(ok({ results: [] })))

    const result = service.get('/v1/dnc_contacts/')
    await vi.runAllTimersAsync()

    await expect(result).resolves.toEqual({ results: [] })
    expect(http.get).toHaveBeenCalledTimes(2)
  })

  it('gives up a GET after the retry cap', async () => {
    vi.useFakeTimers()
    http.get.mockReturnValue(throwError(() => axiosError(500)))

    const result = service.get('/v1/dnc_contacts/')
    const assertion = expect(result).rejects.toBeInstanceOf(AxiosError)
    await vi.runAllTimersAsync()
    await assertion
    // initial attempt + MAX_RETRIES (2)
    expect(http.get).toHaveBeenCalledTimes(3)
  })

  // A caller whose read only sharpens a rare retry cannot spend the shared
  // 429/5xx backoff (1s + 2s) on it.
  it('does not retry a GET when the caller opts out', async () => {
    http.get.mockReturnValue(throwError(() => axiosError(429)))

    await expect(
      service.get('/v1/numbers/rented_calling_numbers/', {}, { retry: false }),
    ).rejects.toBeInstanceOf(AxiosError)
    expect(http.get).toHaveBeenCalledTimes(1)
  })

  it('lets a caller cap the configured timeout', async () => {
    http.get.mockReturnValue(of(ok({ results: [] })))

    await service.get(
      '/v1/numbers/rented_calling_numbers/',
      { timeout: 2500 },
      { retry: false },
    )

    expect(http.get).toHaveBeenCalledWith(
      '/v1/numbers/rented_calling_numbers/',
      expect.objectContaining({ timeout: 2500 }),
    )
  })

  it('returns the parsed body on a PUT 200', async () => {
    http.put.mockReturnValue(of(ok({ pk_str: 'vb_1', status: 1 })))

    await expect(
      service.put('/v1/voice_broadcasts/vb_1/', { status: 1 }),
    ).resolves.toEqual({ pk_str: 'vb_1', status: 1 })
    expect(http.put).toHaveBeenCalledTimes(1)
  })

  it('returns the parsed body on a PATCH 200', async () => {
    http.patch.mockReturnValue(of(ok({ frequency: 120, status: 2 })))

    await expect(
      service.patch('/v1/voice_broadcasts/vb_1/', { frequency: 120 }),
    ).resolves.toEqual({ frequency: 120, status: 2 })
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('retries a PATCH on a 429 throttle, then succeeds', async () => {
    vi.useFakeTimers()
    http.patch
      .mockReturnValueOnce(throwError(() => axiosError(429)))
      .mockReturnValueOnce(of(ok({ frequency: 120 })))

    const result = service.patch('/v1/voice_broadcasts/vb_1/', {
      frequency: 120,
    })
    await vi.runAllTimersAsync()

    await expect(result).resolves.toEqual({ frequency: 120 })
    expect(http.patch).toHaveBeenCalledTimes(2)
  })

  it('does not retry a PATCH on a 5xx', async () => {
    http.patch.mockReturnValue(throwError(() => axiosError(500)))

    await expect(
      service.patch('/v1/voice_broadcasts/vb_1/', { frequency: 120 }),
    ).rejects.toBeInstanceOf(AxiosError)
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('retries a PUT on a 429 throttle, then succeeds', async () => {
    // A 429 is rejected before the request is processed, so a retry is safe.
    vi.useFakeTimers()
    http.put
      .mockReturnValueOnce(throwError(() => axiosError(429)))
      .mockReturnValueOnce(of(ok({ pk_str: 'vb_1', status: 1 })))

    const result = service.put('/v1/voice_broadcasts/vb_1/', { status: 1 })
    await vi.runAllTimersAsync()

    await expect(result).resolves.toEqual({ pk_str: 'vb_1', status: 1 })
    expect(http.put).toHaveBeenCalledTimes(2)
  })

  it('does not retry a PUT on a 5xx', async () => {
    // A state-transitioning PUT (a voice-broadcast START) may already have
    // executed; retrying could re-trigger the side effect (a double-START).
    http.put.mockReturnValue(throwError(() => axiosError(500)))

    await expect(
      service.put('/v1/voice_broadcasts/vb_1/', { status: 1 }),
    ).rejects.toBeInstanceOf(AxiosError)
    expect(http.put).toHaveBeenCalledTimes(1)
  })
})
