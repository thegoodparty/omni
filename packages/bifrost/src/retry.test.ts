import { APICallError } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import {
  createRetryingFetch,
  healthUrlFor,
  statusFailure,
  transportFailure,
} from './retry'

type Slot = { at: number; probe: boolean }

const clockAndSleep = (onSleep?: (ms: number) => void) => {
  let now = 0
  return {
    now: () => now,
    sleep: async (ms: number) => {
      onSleep?.(ms)
      now += ms
    },
  }
}

const response = (status: number, body = '') => new Response(body, { status })

describe('statusFailure', () => {
  it('calls 503 a rollover', () => {
    expect(statusFailure(503)).toEqual({
      kind: 'rollover',
      status: 503,
      detail: 'HTTP 503',
    })
  })

  it('leaves every other status for the caller to throw', () => {
    for (const status of [400, 401, 402, 403, 404, 429, 500, 502, 504]) {
      expect(statusFailure(status)).toBeUndefined()
    }
  })
})

describe('transportFailure', () => {
  it('reads the cause a fetch error hides', () => {
    const error = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    })
    expect(transportFailure(error)?.kind).toBe('unreachable')
  })

  it('does not retry an error it does not recognise', () => {
    expect(transportFailure(new TypeError('Invalid URL'))).toBeUndefined()
  })
})

describe('healthUrlFor', () => {
  it('puts health beside /v1 at the host root', () => {
    expect(healthUrlFor('https://bifrost.workbench.goodparty.org/v1')).toBe(
      'https://bifrost.workbench.goodparty.org/health',
    )
  })

  it('keeps a port and a subdirectory', () => {
    expect(healthUrlFor('http://localhost:8080/gateway/v1/')).toBe(
      'http://localhost:8080/gateway/health',
    )
  })
})

describe('createRetryingFetch', () => {
  it('returns a successful response without probing', async () => {
    const probes: number[] = []
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      fetch: async () => response(200, 'ok'),
      probe: async () => {
        probes.push(1)
        return true
      },
      ...clockAndSleep(),
    })
    const result = await retrying('https://gateway.test/v1/chat/completions')
    expect(result.status).toBe(200)
    expect(probes).toEqual([])
  })

  it('waits out a rollover and retries once the gateway is healthy', async () => {
    const slots: Slot[] = [
      { at: 0, probe: false },
      { at: 5_000, probe: false },
      { at: 10_000, probe: true },
    ]
    const calls: number[] = []
    const clock = clockAndSleep()
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      fetch: async () => {
        calls.push(clock.now())
        return calls.length === 1 ? response(503) : response(200, 'ok')
      },
      probe: async () => {
        const slot = slots.find((entry) => entry.at === clock.now())
        return slot?.probe ?? false
      },
      ...clock,
    })
    const result = await retrying('https://gateway.test/v1/chat/completions')
    expect(result.status).toBe(200)
    expect(calls).toEqual([0, 10_000])
  })

  it('throws a non-retryable error when the deadline passes on a 503', async () => {
    const clock = clockAndSleep()
    let attempts = 0
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      deadlineMs: 12_000,
      fetch: async () => {
        attempts++
        return response(503)
      },
      probe: async () => false,
      ...clock,
    })
    const error = await retrying(
      'https://gateway.test/v1/chat/completions',
    ).catch((thrown: unknown) => thrown)
    expect(APICallError.isInstance(error)).toBe(true)
    expect(APICallError.isInstance(error) && error.isRetryable).toBe(false)
    expect(APICallError.isInstance(error) && error.statusCode).toBe(503)
    expect(clock.now()).toBe(12_000)
    expect(attempts).toBe(1)
  })

  it('retries an unreachable gateway and throws a non-retryable error on deadline', async () => {
    const clock = clockAndSleep()
    const error = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    })
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      deadlineMs: 10_000,
      fetch: async () => {
        throw error
      },
      probe: async () => false,
      ...clock,
    })
    const thrown = await retrying(
      'https://gateway.test/v1/chat/completions',
    ).catch((caught: unknown) => caught)
    expect(APICallError.isInstance(thrown)).toBe(true)
    expect(APICallError.isInstance(thrown) && thrown.isRetryable).toBe(false)
    expect(APICallError.isInstance(thrown) && thrown.message).toMatch(
      /ECONNREFUSED/,
    )
  })

  it('never retries a refused key or an exhausted budget', async () => {
    for (const status of [401, 402, 403]) {
      const probes: number[] = []
      const retrying = createRetryingFetch({
        baseURL: 'https://gateway.test/v1',
        fetch: async () => response(status),
        probe: async () => {
          probes.push(1)
          return true
        },
        ...clockAndSleep(),
      })
      const result = await retrying('https://gateway.test/v1/chat/completions')
      expect(result.status).toBe(status)
      expect(probes).toEqual([])
    }
  })

  it('hands a 503 from a healthy gateway back to the caller rather than replaying', async () => {
    const clock = clockAndSleep()
    let calls = 0
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      fetch: async () => {
        calls++
        return response(503)
      },
      probe: async () => true,
      ...clock,
    })
    const result = await retrying('https://gateway.test/v1/chat/completions')
    expect(result.status).toBe(503)
    expect(calls).toBe(1)
    expect(clock.now()).toBe(0)
  })

  it('stops waiting when the caller aborts', async () => {
    const controller = new AbortController()
    const retrying = createRetryingFetch({
      baseURL: 'https://gateway.test/v1',
      fetch: async () => response(503),
      probe: async () => false,
      sleep: async () => {
        controller.abort(new Error('cancelled'))
      },
    })
    await expect(
      retrying('https://gateway.test/v1/chat/completions', {
        signal: controller.signal,
      }),
    ).rejects.toThrow('cancelled')
  })
})
