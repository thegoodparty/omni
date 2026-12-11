import { isChunkLoadError } from './isChunkLoadError'
import {
  reportClientError,
  reportClientInterruption,
} from './reportClientError'

const SAME_OUTAGE_MS = 5_000
const REPEAT_WINDOW_MS = 60_000

// For a chunk that failed while the page stayed up: a library loaded on
// demand, or a promise nothing awaited. The first one on a route is a dropped
// request and a log line; one dropped connection fails every chunk in flight
// at once, so failures in the seconds after it are the same outage and are
// logged too. A failure later in the window means the chunk really is
// unreachable, and that is reported. Unlike the route boundaries
// (recoverOrReportRouteError) this never reloads: the page is still usable,
// and a reload would throw away what the user has done on it.
export const reportChunkLoadFailure = (
  error: Error,
  customAttributes?: Partial<Record<string, unknown>>,
) => {
  const key = `chunk-failure:${window.location.pathname}`
  try {
    const firstFailure = window.sessionStorage.getItem(key) ?? -Infinity
    const sinceFirst = Date.now() - Number(firstFailure)
    if (sinceFirst >= SAME_OUTAGE_MS && sinceFirst < REPEAT_WINDOW_MS) {
      reportClientError(error, customAttributes)
      return
    }
    if (sinceFirst >= SAME_OUTAGE_MS) {
      window.sessionStorage.setItem(key, String(Date.now()))
    }
  } catch {
    reportClientError(error, customAttributes)
    return
  }
  reportClientInterruption('A chunk failed to load', {
    ...customAttributes,
    chunkError: error.message,
  })
}

// Faro reports uncaught errors through `window.onerror` and an
// `unhandledrejection` listener, both in the bubble phase on window. A capture
// listener on window runs before either whatever the order they were added in,
// and stopping the event there is what keeps a chunk failure off the exception
// stream the front-end error alerts page on (ENG-11849).
export const interceptUncaughtChunkLoadErrors = () => {
  const intercept = (event: Event, error: unknown) => {
    if (!(error instanceof Error) || !isChunkLoadError(error)) return
    event.stopImmediatePropagation()
    reportChunkLoadFailure(error)
  }
  window.addEventListener('error', (event) => intercept(event, event.error), {
    capture: true,
  })
  window.addEventListener(
    'unhandledrejection',
    (event) => intercept(event, event.reason),
    { capture: true },
  )
}
