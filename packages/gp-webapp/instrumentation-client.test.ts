import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const initializeFaro = vi.fn()
const pushError = vi.fn()
const pushLog = vi.fn()

vi.mock('@grafana/faro-web-sdk', () => ({
  initializeFaro,
  getWebInstrumentations: () => [],
  TransportItemType: { EVENT: 'event', EXCEPTION: 'exception' },
  LogLevel: { WARN: 'warn' },
  faro: { api: { pushError, pushLog } },
}))
vi.mock('@grafana/faro-web-tracing', () => ({
  TracingInstrumentation: vi.fn(),
}))

const loadWith = async ({
  webdriver = false,
  userAgent = 'Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36',
}: {
  webdriver?: boolean
  userAgent?: string
}) => {
  Object.defineProperty(navigator, 'webdriver', {
    value: webdriver,
    configurable: true,
  })
  Object.defineProperty(navigator, 'userAgent', {
    value: userAgent,
    configurable: true,
  })
  await import('./instrumentation-client')
}

type BeforeSend = (item: {
  type: string
  payload: Record<string, unknown>
  meta: Record<string, unknown>
}) => unknown

const loadBeforeSend = async (pathname: string): Promise<BeforeSend> => {
  window.history.pushState({}, '', pathname)
  await loadWith({})
  return initializeFaro.mock.calls[0]![0].beforeSend
}

const exceptionItem = (error: Error) => ({
  type: 'exception',
  payload: { type: error.name, value: error.message },
  meta: {},
})

const chunkError = new Error(
  'Failed to load chunk /_next/static/chunks/22j-6s40gegs9.js from module 355143',
)
chunkError.name = 'ChunkLoadError'

describe('instrumentation-client Faro init', () => {
  beforeEach(() => {
    vi.resetModules()
    initializeFaro.mockClear()
    pushError.mockClear()
    pushLog.mockClear()
    window.sessionStorage.clear()
    vi.stubEnv('NEXT_PUBLIC_FARO_COLLECTOR_URL', 'https://faro.example/collect')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    Reflect.deleteProperty(navigator, 'webdriver')
    Reflect.deleteProperty(navigator, 'userAgent')
    window.history.pushState({}, '', '/')
  })

  it('initializes Faro in a real browser', async () => {
    await loadWith({})
    expect(initializeFaro).toHaveBeenCalledTimes(1)
  })

  it('skips Faro when navigator.webdriver is set', async () => {
    await loadWith({ webdriver: true })
    expect(initializeFaro).not.toHaveBeenCalled()
  })

  it('skips Faro for the E2E user agent marker', async () => {
    await loadWith({
      userAgent: 'Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36 gp-e2e',
    })
    expect(initializeFaro).not.toHaveBeenCalled()
  })

  it('skips Faro when no collector is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_FARO_COLLECTOR_URL', '')
    await loadWith({})
    expect(initializeFaro).not.toHaveBeenCalled()
  })

  describe('beforeSend chunk-load gate', () => {
    beforeEach(() => {
      // The retry it schedules must not navigate in a test.
      vi.useFakeTimers()
    })

    it('holds a chunk-load exception so the retry can log it instead', async () => {
      const beforeSend = await loadBeforeSend('/serve/onboarding')

      expect(beforeSend(exceptionItem(chunkError))).toBeNull()
      expect(pushLog).toHaveBeenCalledWith(
        ['Retrying after a chunk failed to load'],
        expect.anything(),
      )
      expect(pushError).not.toHaveBeenCalled()
    })

    it('holds a repeated report of the same failure without logging twice', async () => {
      const beforeSend = await loadBeforeSend('/serve/onboarding')

      expect(beforeSend(exceptionItem(chunkError))).toBeNull()
      expect(beforeSend(exceptionItem(chunkError))).toBeNull()
      expect(pushLog).toHaveBeenCalledOnce()
    })

    it('keeps an exception that is not a chunk-load failure', async () => {
      const beforeSend = await loadBeforeSend('/dashboard')

      const item = exceptionItem(new Error('Connection closed'))
      expect(beforeSend(item)).toBe(item)
      expect(pushLog).not.toHaveBeenCalled()
    })

    it('still drops exceptions raised outside a product route', async () => {
      const beforeSend = await loadBeforeSend('/')

      expect(
        beforeSend(exceptionItem(new Error('Connection closed'))),
      ).toBeNull()
      expect(pushLog).not.toHaveBeenCalled()
    })
  })
})
