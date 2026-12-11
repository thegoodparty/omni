import { ErrorsInstrumentation } from '@grafana/faro-web-sdk'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  interceptUncaughtChunkLoadErrors,
  reportChunkLoadFailure,
} from './reportChunkLoadFailure'
import {
  reportClientError,
  reportClientInterruption,
} from './reportClientError'

vi.mock('./reportClientError', () => ({
  reportClientError: vi.fn(),
  reportClientInterruption: vi.fn(),
}))

const chunkError = () => {
  const error = new Error(
    'Failed to load chunk /_next/static/chunks/22j-6s40gegs9.js from module 355143',
  )
  error.name = 'ChunkLoadError'
  return error
}

const faroPushError = vi.fn()

const raiseUncaught = (error: Error) =>
  window.dispatchEvent(
    new ErrorEvent('error', { error, message: error.message }),
  )

const rejectUnhandled = (reason: unknown) => {
  const event = new Event('unhandledrejection')
  Object.assign(event, { reason })
  window.dispatchEvent(event)
}

beforeAll(() => {
  // Faro's own listeners, added after ours as instrumentation-client.ts does
  // and also added before, to show the order does not matter.
  const faroFirst = new ErrorsInstrumentation()
  Object.assign(faroFirst, { api: { pushError: faroPushError } })
  faroFirst.initialize()
  interceptUncaughtChunkLoadErrors()
  const faroAfter = new ErrorsInstrumentation()
  Object.assign(faroAfter, { api: { pushError: faroPushError } })
  faroAfter.initialize()
})

beforeEach(() => {
  vi.useFakeTimers()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/serve/onboarding')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('logs the first chunk failure on a route and reports a repeat within a minute', () => {
  const error = chunkError()
  reportChunkLoadFailure(error, { context: 'serveWarmWelcome.confetti' })

  expect(reportClientInterruption).toHaveBeenCalledWith(
    'A chunk failed to load',
    { context: 'serveWarmWelcome.confetti', chunkError: error.message },
  )
  expect(reportClientError).not.toHaveBeenCalled()

  vi.advanceTimersByTime(5_000)
  reportChunkLoadFailure(error, { context: 'serveWarmWelcome.confetti' })

  expect(reportClientError).toHaveBeenCalledWith(error, {
    context: 'serveWarmWelcome.confetti',
  })
})

it('logs every failure of one outage, without reporting any', () => {
  reportChunkLoadFailure(chunkError())
  vi.advanceTimersByTime(1_000)
  reportChunkLoadFailure(chunkError())
  vi.advanceTimersByTime(3_999)
  reportChunkLoadFailure(chunkError())

  expect(reportClientInterruption).toHaveBeenCalledTimes(3)
  expect(reportClientError).not.toHaveBeenCalled()
})

it('logs again once the window has passed, and counts each route apart', () => {
  reportChunkLoadFailure(chunkError())
  window.history.replaceState(null, '', '/dashboard')
  reportChunkLoadFailure(chunkError())
  vi.advanceTimersByTime(60_000)
  reportChunkLoadFailure(chunkError())

  expect(reportClientInterruption).toHaveBeenCalledTimes(3)
  expect(reportClientError).not.toHaveBeenCalled()
})

it('reports the error if the failure cannot be tracked', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage unavailable')
  })
  const error = chunkError()
  reportChunkLoadFailure(error)

  expect(reportClientError).toHaveBeenCalledWith(error, undefined)
  expect(reportClientInterruption).not.toHaveBeenCalled()
})

it('keeps an unhandled chunk rejection from Faro and logs it instead', () => {
  rejectUnhandled(chunkError())

  expect(faroPushError).not.toHaveBeenCalled()
  expect(reportClientInterruption).toHaveBeenCalledOnce()
  expect(reportClientError).not.toHaveBeenCalled()
})

it('keeps an uncaught chunk error from Faro and logs it instead', () => {
  raiseUncaught(chunkError())

  expect(faroPushError).not.toHaveBeenCalled()
  expect(reportClientInterruption).toHaveBeenCalledOnce()
})

it('reports a repeated uncaught chunk failure exactly once', () => {
  const error = chunkError()
  rejectUnhandled(error)
  vi.advanceTimersByTime(5_000)
  rejectUnhandled(error)

  expect(faroPushError).not.toHaveBeenCalled()
  expect(reportClientError).toHaveBeenCalledOnce()
  expect(reportClientError).toHaveBeenCalledWith(error, undefined)
})

it('leaves other uncaught errors to Faro', () => {
  raiseUncaught(new Error('Connection closed'))
  rejectUnhandled(new Error('Connection closed'))
  rejectUnhandled('not an error')

  expect(faroPushError).toHaveBeenCalledTimes(6)
  expect(reportClientInterruption).not.toHaveBeenCalled()
  expect(reportClientError).not.toHaveBeenCalled()
})
