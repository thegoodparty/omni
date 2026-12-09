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

// Each test loads a fresh copy of the module, so the listeners it registers have
// to come off the window again or the next copy would retry alongside them.
const registered: Array<{ type: string; listener: EventListener }> = []

const loadBeforeSend = async (pathname: string): Promise<BeforeSend> => {
  window.location.pathname = pathname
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

const reload = vi.fn()

describe('instrumentation-client Faro init', () => {
  beforeEach(() => {
    vi.resetModules()
    initializeFaro.mockClear()
    pushError.mockClear()
    pushLog.mockClear()
    reload.mockClear()
    window.sessionStorage.clear()
    vi.useFakeTimers()
    // jsdom's own location cannot be reloaded, and the retry calls that.
    vi.stubGlobal('location', { pathname: '/dashboard', origin: '', reload })
    const addEventListener = window.addEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation(
      (type, listener, options) => {
        registered.push({ type, listener: listener as EventListener })
        addEventListener(type, listener, options)
      },
    )
    vi.stubEnv('NEXT_PUBLIC_FARO_COLLECTOR_URL', 'https://faro.example/collect')
  })

  afterEach(() => {
    for (const { type, listener } of registered) {
      window.removeEventListener(type, listener)
    }
    registered.length = 0
    vi.unstubAllEnvs()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    Reflect.deleteProperty(navigator, 'webdriver')
    Reflect.deleteProperty(navigator, 'userAgent')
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

  describe('chunk-load retry', () => {
    it('retries an uncaught chunk-load error the browser reports', async () => {
      await loadWith({})

      window.dispatchEvent(
        new ErrorEvent('error', {
          error: chunkError,
          message: chunkError.message,
        }),
      )
      expect(pushLog).toHaveBeenCalledWith(
        ['Retrying after a chunk failed to load'],
        expect.anything(),
      )
      expect(reload).not.toHaveBeenCalled()

      vi.advanceTimersByTime(500)
      expect(reload).toHaveBeenCalledOnce()
    })

    it('retries a chunk-load rejection the browser leaves unhandled', async () => {
      await loadWith({})

      const rejection = new Event('unhandledrejection')
      Object.assign(rejection, { reason: chunkError })
      window.dispatchEvent(rejection)

      vi.advanceTimersByTime(500)
      expect(reload).toHaveBeenCalledOnce()
    })

    it('retries with no tracker configured, so the page still recovers', async () => {
      vi.stubEnv('NEXT_PUBLIC_FARO_COLLECTOR_URL', '')
      await loadWith({})

      window.dispatchEvent(
        new ErrorEvent('error', {
          error: chunkError,
          message: chunkError.message,
        }),
      )
      vi.advanceTimersByTime(500)

      expect(initializeFaro).not.toHaveBeenCalled()
      expect(reload).toHaveBeenCalledOnce()
    })

    it('holds the tracker copy of a failure that is already being retried', async () => {
      const beforeSend = await loadBeforeSend('/serve/onboarding')

      window.dispatchEvent(
        new ErrorEvent('error', {
          error: chunkError,
          message: chunkError.message,
        }),
      )

      expect(beforeSend(exceptionItem(chunkError))).toBeNull()
    })

    it('still sends another error that arrives while the retry is pending', async () => {
      const beforeSend = await loadBeforeSend('/serve/onboarding')

      window.dispatchEvent(
        new ErrorEvent('error', {
          error: chunkError,
          message: chunkError.message,
        }),
      )

      const item = exceptionItem(new Error('Connection closed'))
      expect(beforeSend(item)).toBe(item)
    })

    it('does not retry a chunk-shaped error a call site caught and reported', async () => {
      const beforeSend = await loadBeforeSend('/serve/onboarding')

      const item = exceptionItem(chunkError)
      expect(beforeSend(item)).toBe(item)

      vi.advanceTimersByTime(500)
      expect(pushLog).not.toHaveBeenCalled()
      expect(reload).not.toHaveBeenCalled()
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
