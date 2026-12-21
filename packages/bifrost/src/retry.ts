import { APICallError } from '@ai-sdk/provider'

export const DEFAULT_BIFROST_BASE_URL =
  'https://bifrost.workbench.goodparty.org/v1'

// A Bifrost deploy replaces the single OSS task, and the load balancer answers
// 503 for roughly three minutes until the new one is healthy. The budget covers
// one rollover with headroom; a longer outage is a real outage.
export const ROLLOVER_DEADLINE_MS = 240_000
export const PROBE_INTERVAL_MS = 5_000
export const PROBE_TIMEOUT_MS = 3_000

// Connection-level failures a retry can outlast. Errs towards missing one
// rather than retrying a request that really is wrong: an unmatched error is
// thrown on the first attempt.
const TRANSPORT_FAILURE =
  /(ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|other side closed|fetch failed|network error|connection (?:refused|reset|closed|lost)|getaddrinfo|no such host|TLS|handshake|timed out)/i

export type BifrostFailure = {
  kind: 'rollover' | 'unreachable'
  status?: number
  detail: string
}

const describe = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause
  const causeText =
    cause instanceof Error
      ? `${'code' in cause && typeof cause.code === 'string' ? `${cause.code} ` : ''}${cause.message}`
      : ''
  return [error.message, causeText].filter(Boolean).join(' ')
}

const aborted = (signal?: AbortSignal | null) => signal?.aborted === true

export const statusFailure = (status: number): BifrostFailure | undefined =>
  status === 503 ? { kind: 'rollover', status, detail: 'HTTP 503' } : undefined

export const transportFailure = (
  error: unknown,
): BifrostFailure | undefined => {
  const detail = describe(error)
  return TRANSPORT_FAILURE.test(detail)
    ? { kind: 'unreachable', detail }
    : undefined
}

const defaultSleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (aborted(signal)) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })

// The gateway's health route sits beside /v1 at the host root and is
// unauthenticated by design, so a probe needs no key. During a rollover it
// answers 503 and goes green exactly when inference works again, which makes it
// a better signal than retrying inference, which spends a request per attempt.
export const healthUrlFor = (baseURL: string): string => {
  try {
    const url = new URL(baseURL)
    url.pathname = `${url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}/health`
    url.search = ''
    return url.toString()
  } catch {
    return ''
  }
}

export const probeGatewayHealth = async ({
  baseURL,
  fetchFn = fetch,
  timeoutMs = PROBE_TIMEOUT_MS,
}: {
  baseURL: string
  fetchFn?: typeof fetch
  timeoutMs?: number
}): Promise<boolean> => {
  const url = healthUrlFor(baseURL)
  if (!url) return false
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    await response.body?.cancel()
    return response.ok
  } catch {
    return false
  }
}

export type RetryingFetchOptions = {
  baseURL: string
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>
  probe?: () => Promise<boolean>
  deadlineMs?: number
  probeIntervalMs?: number
}

export const createRetryingFetch = (options: RetryingFetchOptions) => {
  const inner = options.fetch ?? fetch
  const now = options.now ?? (() => Date.now())
  const sleep = options.sleep ?? defaultSleep
  const deadlineMs = options.deadlineMs ?? ROLLOVER_DEADLINE_MS
  const probeIntervalMs = options.probeIntervalMs ?? PROBE_INTERVAL_MS
  const probe =
    options.probe ??
    (() => probeGatewayHealth({ baseURL: options.baseURL, fetchFn: inner }))

  // One probe, with a throw treated as a red gateway: a probe that cannot answer
  // is evidence of nothing, and the wait below is where waiting belongs.
  const healthyNow = async (): Promise<boolean> => {
    try {
      return await probe()
    } catch {
      return false
    }
  }

  // Sleeps first, then probes: a gateway that answers 503 while /health is red
  // is mid-rollover, and the probe goes green only once the new task serves.
  const waitForGateway = async (
    deadline: number,
    signal?: AbortSignal | null,
  ): Promise<boolean> => {
    for (;;) {
      const left = deadline - now()
      if (left <= 0) return false
      await sleep(Math.min(probeIntervalMs, left), signal)
      if (aborted(signal)) return false
      if (now() >= deadline) return false
      if (await probe()) return true
    }
  }

  const urlOf = (input: Parameters<typeof fetch>[0]): string =>
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url

  // The AI SDK retries a retryable error itself, and a 503 or a network error
  // is retryable to it, so handing either one back would start a whole new
  // deadline per attempt. After ours expires the error has to be one the SDK
  // will not retry. Any cause carrying a network code is re-marked retryable
  // by the SDK, which is why the detail lives in the message and not in cause.
  const exhausted = (
    url: string,
    init: RequestInit | undefined,
    last: { response?: Response; error?: unknown },
  ) => {
    if (last.response !== undefined) {
      return new APICallError({
        message: `Bifrost answered ${last.response.status} for ${deadlineMs}ms`,
        url,
        requestBodyValues: init?.body,
        statusCode: last.response.status,
        isRetryable: false,
      })
    }
    return new APICallError({
      message: `Bifrost unreachable for ${deadlineMs}ms: ${describe(last.error)}`,
      url,
      requestBodyValues: init?.body,
      isRetryable: false,
    })
  }

  const retryingFetch: typeof fetch = async (input, init) => {
    const signal = init?.signal
    const deadline = now() + deadlineMs
    const last: { response?: Response; error?: unknown } = {}

    for (;;) {
      try {
        const response = await inner(input, init)
        if (response.ok || !statusFailure(response.status)) return response
        last.response = response
        last.error = undefined
      } catch (error) {
        if (aborted(signal)) throw error
        if (!transportFailure(error)) throw error
        last.response = undefined
        last.error = error
      }

      // A 503 or a connection failure is a rollover only while /health is red.
      // A healthy gateway answering 503 is an upstream provider failing, which
      // resending the request would not fix, so it goes back to the SDK's own
      // bounded backoff rather than replaying for four minutes.
      if (!(await healthyNow())) {
        const healthy = await waitForGateway(deadline, signal)
        if (aborted(signal)) throw signal?.reason ?? new Error('aborted')
        if (healthy) continue
        throw exhausted(urlOf(input), init, last)
      }
      if (last.response !== undefined) return last.response
      throw last.error
    }
  }

  return retryingFetch
}
