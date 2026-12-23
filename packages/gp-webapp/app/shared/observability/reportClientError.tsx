import { faro, LogLevel } from '@grafana/faro-web-sdk'
import { isMissingSessionError } from 'gpApi/unauthorized'

const faroContext = (
  customAttributes?: Partial<Record<string, unknown>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(customAttributes ?? {}).map(([key, value]) => [
      key,
      typeof value === 'string' ? value : (JSON.stringify(value) ?? ''),
    ]),
  )

export const reportClientError = (
  error: unknown,
  customAttributes?: Partial<Record<string, unknown>>,
) => {
  // A request that went out without a session is a signed-out state, not a
  // defect in what we shipped: the request layer already sends the user to sign
  // in (gpApi/unauthorized.ts), and reporting it here filed a "new front-end
  // error" alert each time a session Clerk had ended surfaced as a failed fetch
  // (ENG-11674). A 401 a route raises with a live session is still reported.
  if (isMissingSessionError(error)) return

  const reportable =
    error instanceof Error
      ? error
      : new Error(typeof error === 'string' ? error : JSON.stringify(error))
  // `faro.api` exists only once instrumentation-client.ts has initialized
  // Faro, which it skips where no collector is configured and in automated
  // browsers.
  faro.api?.pushError(reportable, { context: faroContext(customAttributes) })
}

/**
 * A failure the browser raised about something we asked it for, which no change
 * of ours can prevent: a dropped connection, or a payment Stripe refused for a
 * reason it told the buyer (a declined card, a mistyped field), not a defect in
 * our code. It goes to Faro as a log line, never as an exception, because the
 * exception stream is what the front-end error alerts page on and neither is an
 * error anyone here can fix (ENG-11724, ENG-11776).
 *
 * A guard that had to engage also belongs here rather than on that stream: it
 * is doing its job, and what a reader needs is the numbers it saw. The walk's
 * route fit logs the canvas and sheet heights behind its band this way
 * (ENG-11804), because an exception there would have paged on every device the
 * guard protects.
 */
export const reportClientInterruption = (
  message: string,
  customAttributes?: Partial<Record<string, unknown>>,
) => {
  faro.api?.pushLog([message], {
    level: LogLevel.WARN,
    context: faroContext(customAttributes),
  })
}

/**
 * Counts something we deliberately kept out of the exception stream, as a Faro
 * measurement.
 *
 * `reportClientInterruption` writes a Faro log line, and the gp-webapp prod
 * stream stores only `event`, `exception` and `measurement` lines — no `log`
 * kind at all. A filtered failure therefore leaves nothing to read or chart, so
 * stopping it from paging would also stop it being counted (ENG-11836). A
 * measurement is stored, so the rate stays visible.
 */
export const reportClientMeasurement = (
  type: string,
  customAttributes?: Partial<Record<string, unknown>>,
) => {
  // `context` belongs in the options: pushMeasurement overwrites the payload's
  // own context with it, so passing it on the payload drops it.
  faro.api?.pushMeasurement(
    { type, values: { count: 1 } },
    { context: faroContext(customAttributes) },
  )
}
