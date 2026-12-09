import { isChunkLoadError } from './isChunkLoadError'
import {
  reportClientError,
  reportClientInterruption,
} from './reportClientError'

const RETRY_WINDOW_MS = 60_000

// One retry in flight per tab. The browser can raise the same failure through
// two channels at once (its own error/unhandled-rejection handler and the route
// boundary rendering it), and the second must not log or reload again.
let scheduled: ReturnType<typeof setTimeout> | null = null

// Without a place to remember the retry, every reload would look like a first
// failure and reload-loop. Remember that instead, and report from then on.
let retryUnavailable = false

/**
 * True while a chunk-load retry is waiting to reload, i.e. the failure it
 * answers is already handled and must not be reported.
 */
export const isChunkRetryPending = (): boolean => scheduled !== null

/**
 * The one policy for a script chunk that failed to load: log the interruption,
 * reload once after 500ms so that log reaches Faro first, and report the
 * exception instead when this page in this tab already retried in the last
 * minute, so a deploy that stays broken still pages.
 *
 * It runs for a failure nobody handled: the browser's own error and
 * unhandled-rejection handlers in `instrumentation-client.ts`, which are
 * registered whether or not the tracker is on. The route boundaries, including
 * `app/global-error.tsx`, call it for the error they render; the tracker's send
 * filter does not, it only drops the tracker's copy of a failure that is
 * already being retried, so a failure a call site caught and reported never
 * reloads the page under it (ENG-11849).
 *
 * Returns the function that cancels the reload it scheduled, for a boundary
 * that recovers on its own before it fires. Returns undefined when this tab has
 * not earned a retry, and the caller has to report the error.
 */
export const retryChunkLoadOnce = (error: Error): (() => void) | undefined => {
  if (!isChunkLoadError(error) || retryUnavailable || isChunkRetryPending()) {
    return undefined
  }

  const key = `chunk-reload:${window.location.pathname}`
  try {
    const lastReload = window.sessionStorage.getItem(key)
    if (
      lastReload !== null &&
      Date.now() - Number(lastReload) < RETRY_WINDOW_MS
    ) {
      return undefined
    }
  } catch {
    retryUnavailable = true
    return undefined
  }

  reportClientInterruption('Retrying after a chunk failed to load')
  // Faro sends what it has batched every 250ms. Reloading on the spot could
  // tear the page down before the batch holding this log goes out.
  const reload = setTimeout(() => {
    scheduled = null
    try {
      window.sessionStorage.setItem(key, String(Date.now()))
    } catch {
      retryUnavailable = true
      reportClientError(error)
      return
    }
    window.location.reload()
  }, 500)
  scheduled = reload
  return () => {
    clearTimeout(reload)
    scheduled = null
  }
}
