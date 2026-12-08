import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./reportClientError', () => ({
  reportClientError: vi.fn(),
  reportClientInterruption: vi.fn(),
}))

// The pending retry and the unusable-marker flag live in the module, so every
// test loads its own copy of it and of the module it reports through.
const load = async () => {
  vi.resetModules()
  const recovery = await import('./chunkLoadRecovery')
  const reporting = await import('./reportClientError')
  return {
    ...recovery,
    reportClientError: reporting.reportClientError as ReturnType<typeof vi.fn>,
    reportClientInterruption: reporting.reportClientInterruption as ReturnType<
      typeof vi.fn
    >,
  }
}

const chunkError = new Error('Failed to load chunk /_next/static/chunks/a.js')
const reload = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('location', {
    pathname: '/serve/onboarding',
    reload,
  })
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('retryChunkLoadOnce', () => {
  it('logs a first chunk-load failure and reloads once after the flush window', async () => {
    const { retryChunkLoadOnce, reportClientError, reportClientInterruption } =
      await load()

    retryChunkLoadOnce(chunkError)
    expect(reportClientInterruption).toHaveBeenCalledWith(
      'Retrying after a chunk failed to load',
    )
    expect(reload).not.toHaveBeenCalled()

    vi.advanceTimersByTime(500)

    expect(reload).toHaveBeenCalledOnce()
    expect(reportClientError).not.toHaveBeenCalled()
  })

  it('leaves a chunk-load failure inside the window to the reporting caller', async () => {
    const { retryChunkLoadOnce, reportClientError } = await load()

    retryChunkLoadOnce(chunkError)
    vi.advanceTimersByTime(500)
    expect(retryChunkLoadOnce(chunkError)).toBeUndefined()
    vi.advanceTimersByTime(500)

    expect(reportClientError).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('holds a second report of the same failure while its retry is pending', async () => {
    const {
      retryChunkLoadOnce,
      isChunkRetryPending,
      reportClientInterruption,
    } = await load()

    retryChunkLoadOnce(chunkError)
    expect(isChunkRetryPending()).toBe(true)

    // The boundary reports the same failure the browser handler already
    // retried; the filter must not log or reload for it a second time.
    expect(retryChunkLoadOnce(chunkError)).toBeUndefined()
    expect(reportClientInterruption).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(500)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('does not spend the retry when the caller cancels before the reload', async () => {
    const { retryChunkLoadOnce, isChunkRetryPending } = await load()

    retryChunkLoadOnce(chunkError)?.()
    expect(isChunkRetryPending()).toBe(false)
    vi.advanceTimersByTime(500)
    expect(reload).not.toHaveBeenCalled()

    retryChunkLoadOnce(chunkError)
    vi.advanceTimersByTime(500)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reports instead of retrying when the marker cannot be stored, once', async () => {
    const { retryChunkLoadOnce, reportClientError, reportClientInterruption } =
      await load()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage unavailable')
    })

    retryChunkLoadOnce(chunkError)
    vi.advanceTimersByTime(500)
    expect(reportClientError).toHaveBeenCalledWith(chunkError)
    expect(reload).not.toHaveBeenCalled()

    // No retry can be remembered, so a second failure must report rather than
    // schedule another reload.
    expect(retryChunkLoadOnce(chunkError)).toBeUndefined()
    vi.advanceTimersByTime(500)
    expect(reportClientInterruption).toHaveBeenCalledOnce()
    expect(reportClientError).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
  })

  it('leaves the report to the caller when the marker cannot be read, once', async () => {
    const { retryChunkLoadOnce, reportClientError } = await load()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage unavailable')
    })

    expect(retryChunkLoadOnce(chunkError)).toBeUndefined()
    expect(retryChunkLoadOnce(chunkError)).toBeUndefined()
    vi.advanceTimersByTime(500)

    expect(reportClientError).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('ignores an error that is not a chunk-load failure', async () => {
    const {
      retryChunkLoadOnce,
      isChunkRetryPending,
      reportClientInterruption,
    } = await load()

    expect(retryChunkLoadOnce(new Error('Connection closed'))).toBeUndefined()
    expect(isChunkRetryPending()).toBe(false)
    expect(reportClientInterruption).not.toHaveBeenCalled()
  })
})
