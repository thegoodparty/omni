import {
  BadGatewayException,
  HttpException,
  HttpExceptionOptions,
  Injectable,
} from '@nestjs/common'
import { isAxiosError } from 'axios'
import { PinoLogger } from 'nestjs-pino'

// CallHub returns errors as { error_message } (e.g. the deprecated-host 403),
// { detail } (DRF throttle/permission), or DRF field maps. We surface a short
// message and always map to 502 — a vendor failure, not a client error.
interface CallhubErrorData {
  error_message?: string
  detail?: string
  // CallHub's generic "something went wrong, please try again" 4xx nests its
  // text one level deeper than the DRF shapes above.
  data?: { error?: string }
  [key: string]: unknown
}

interface CallhubErrorInfo {
  error: unknown
  // Overrides the generic message shown to the caller.
  customMessage?: string
  logger?: PinoLogger
}

// A PERMANENT CallHub failure: a 4xx client/validation error (a bad request
// that will not succeed on retry), as opposed to a transient 5xx / network
// failure or a 429 throttle. Extends BadGatewayException so the HTTP status and
// generic message are UNCHANGED for every caller (a CallHub error is still a
// 502 vendor failure to the client) — the distinct class only lets a caller
// that retries (the robocall send sweeps) tell "stop retrying, this is
// permanent" from "retry, this was transient". 429 stays transient (throttle).
export class CallhubPermanentError extends BadGatewayException {
  // The CallHub `detail` code from the response body (e.g. 'low_credit'), when
  // one was present, so a caller can act on a specific permanent failure
  // without re-parsing the axios cause.
  readonly callhubDetail?: string

  constructor(
    objectOrError?: string | object,
    descriptionOrOptions?: string | HttpExceptionOptions,
    callhubDetail?: string,
  ) {
    super(objectOrError, descriptionOrOptions)
    this.callhubDetail = callhubDetail
  }
}

// A transient CallHub failure whose transience is read off the RESPONSE BODY
// (a recoverable `detail` code) rather than the HTTP status — the throttle
// cases, which CallHub reports as a 400 the status alone would misread as
// permanent. Extends BadGatewayException so every existing caller is unchanged
// (still a 502, still not a CallhubPermanentError, so staging/send still treat
// it as transient and revert rather than fail). The distinct class only lets a
// retrying caller READ the code and act on the specific throttle — the send
// sweep backs off the rest of its pass on `over_cps_limit`.
export class CallhubRecoverableError extends BadGatewayException {
  readonly callhubDetail?: string

  constructor(
    objectOrError?: string | object,
    descriptionOrOptions?: string | HttpExceptionOptions,
    callhubDetail?: string,
  ) {
    super(objectOrError, descriptionOrOptions)
    this.callhubDetail = callhubDetail
  }
}

// CallHub's out-of-account-credit code on a launch 4xx. Permanent for retry
// purposes (waiting adds no credit), but worth a distinct operator alert since
// topping up the CallHub account unblocks it.
export const CALLHUB_LOW_CREDIT_DETAIL = 'low_credit'

// CallHub's calls-per-second throttle code on a launch 4xx (see
// RECOVERABLE_4XX_DETAILS below). Recoverable by waiting, so the send sweep
// backs off the rest of its pass on it rather than failing the run.
export const CALLHUB_OVER_CPS_LIMIT_DETAIL = 'over_cps_limit'

// The vendor detail is not guaranteed to be a normalized string (see
// isRecoverableDetail above), so guard the type and match
// case/space-insensitively — a non-string must not throw and a `Low_Credit`
// variant must not silently skip the operator alert.
export const isLowCreditDetail = (detail?: string): boolean =>
  typeof detail === 'string' &&
  detail.trim().toLowerCase() === CALLHUB_LOW_CREDIT_DETAIL

// Same type/normalization discipline as isLowCreditDetail: the send sweep's
// back-off must survive a non-string or `Over_CPS_Limit` variant.
export const isOverCpsLimitDetail = (detail?: string): boolean =>
  typeof detail === 'string' &&
  detail.trim().toLowerCase() === CALLHUB_OVER_CPS_LIMIT_DETAIL

// CallHub `detail` codes that arrive on a 4xx but are NOT properties of the
// request, so the identical call succeeds on the next attempt.
//
// `over_cps_limit` is CallHub's calls-per-second throttle. It is the same kind
// of condition as the 429 already on RECOVERABLE_4XX below — "too much dialing
// in flight right now, ask again later" — but CallHub reports it as a 400, so
// the HTTP status alone cannot see that it is a throttle and it lands on the
// permanent side of a list whose whole purpose is to keep throttles off it.
//
// WHY A MISCLASSIFICATION HERE IS EXPENSIVE, and why this is matched on the
// body rather than left to the status: the robocall send sweep reads
// CallhubPermanentError as "the START was definitively refused, fail the run",
// which voids the candidate's Stripe hold and makes a staged, paid,
// compliance-passed robocall terminal `send_failed` that no sweep revives. On
// 2026-09-29 that discarded outreachId 83747 over a throttle that had cleared
// long before anyone read the alert. Transient instead means `reconcileDialing`
// reverts the run to `authorized` on a confirmed-PAUSED status read and the next
// sweep relaunches it, bounded by the Stripe hold window — a hold that lapses
// first lands in `hold_failed` with a candidate milestone, so retrying cannot
// run forever or silently drop a run.
//
// Add to this list only a code that is genuinely recoverable by waiting. A code
// that describes the request (a rejected caller ID, a malformed payload) belongs
// on the permanent side, because retrying it burns the hold window to no end.
const RECOVERABLE_4XX_DETAILS = [CALLHUB_OVER_CPS_LIMIT_DETAIL]

// CallHub rejects a bulk contact import with a 400 whose body is a bare array
// of messages (no `detail`) while an earlier import on the same account is
// still running. The account is shared by every outreach, so two robocalls
// staging at once collide on it, and the same call succeeds once the first
// import finishes. Matched by phrase because the body carries no code.
const IMPORT_IN_PROGRESS_PATTERN = /import is currently in progress/i

const isImportInProgress = (data: unknown): boolean =>
  Array.isArray(data) &&
  data.some(
    (message) =>
      typeof message === 'string' && IMPORT_IN_PROGRESS_PATTERN.test(message),
  )

// CallHub's generic retryable error: a 400 with no code whose text asks the
// caller to try again, nested at data.data.error. The DRF readers above never
// looked there, so the status alone read it as permanent and a vendor blip
// failed the caller outright (ENG-11880, 2026-12-10). Matched by phrase
// because the body carries no code.
const GENERIC_RETRYABLE_ERROR_PATTERN = /try again/i

const isGenericRetryableError = (data?: CallhubErrorData): boolean => {
  const message = data?.data?.error
  return (
    typeof message === 'string' && GENERIC_RETRYABLE_ERROR_PATTERN.test(message)
  )
}

// CallHub's low-credit refusal on the number-rental endpoint nests prose at
// data.data.error instead of carrying the launch's `detail: "low_credit"` code.
const LOW_CREDIT_ERROR_PATTERN = /enough credits/i

const isNestedLowCreditError = (data?: CallhubErrorData): boolean => {
  const message = data?.data?.error
  return typeof message === 'string' && LOW_CREDIT_ERROR_PATTERN.test(message)
}

// Our own code for that collision, carried as `callhubDetail` on the
// CallhubRecoverableError. CallHub sends no code for it, so this one is
// synthetic; it lets a caller tell the collision apart from other transient
// failures (staging logs a countable warn line on it).
export const CALLHUB_IMPORT_IN_PROGRESS_DETAIL = 'import_in_progress'

export const isImportInProgressDetail = (detail?: string): boolean =>
  detail === CALLHUB_IMPORT_IN_PROGRESS_DETAIL

const isRecoverableDetail = (data?: CallhubErrorData): boolean => {
  const detail = data?.detail
  return (
    typeof detail === 'string' &&
    RECOVERABLE_4XX_DETAILS.includes(detail.trim().toLowerCase())
  )
}

const isRecoverableBody = (data?: CallhubErrorData): boolean =>
  isRecoverableDetail(data) ||
  isImportInProgress(data) ||
  isGenericRetryableError(data)

// Statuses the shared classifier treats as TRANSIENT: 429 throttle, 401 auth (a
// rotated/expired token recovers on the next attempt), 408 request timeout.
// handleApiError reads the whole list, so a caller that does not repeat the
// request keeps treating every one of them as retryable-by-someone.
const RECOVERABLE_4XX_STATUSES = [401, 408, 429]

// The subset of the above a caller may actually REPEAT the request on. A 408 is
// transient but not repeat-safe: it says only that we stopped waiting, not that
// CallHub refused the request before processing it, so the work may already
// have happened. That is money on the rental POST (POST /v1/numbers/rent/
// carries a recurring charge) — repeating a 408 there can rent and bill a
// second number (Cursor Bugbot finding, 2026-12-10).
const REPEATABLE_4XX_STATUSES = [401, 429]

// True when a CallHub failure is safe for a caller to repeat: CallHub rejected
// the request BEFORE processing it (a 4xx) and the shared classifier reads it
// as transient, by status or by the verbatim vendor body. 5xx, 408 and network
// failures are false because the request may already have executed — retrying
// a rental on one of those could rent (and bill) a second number.
export const isRecoverableCallhubError = (error: unknown): boolean => {
  if (error instanceof CallhubRecoverableError) return true
  if (error instanceof CallhubPermanentError) return false
  if (!isAxiosError<CallhubErrorData>(error)) return false
  const status = error.response?.status
  if (typeof status !== 'number' || status < 400 || status >= 500) return false
  return (
    REPEATABLE_4XX_STATUSES.includes(status) ||
    isRecoverableBody(error.response?.data)
  )
}

@Injectable()
export class CallhubErrorHandlingService {
  handleApiError(info: CallhubErrorInfo): never {
    const { error, customMessage, logger } = info
    const generic = 'CallHub API error'

    // An already-mapped HttpException (e.g. a BadRequest we threw upstream)
    // propagates unchanged.
    if (error instanceof HttpException) {
      logger?.error({ err: error }, generic)
      throw error
    }

    if (isAxiosError<CallhubErrorData>(error)) {
      const status = error.response?.status
      const data = error.response?.data
      const parsed =
        data?.error_message ??
        data?.detail ??
        (data ? JSON.stringify(data) : error.message)
      // Log the status + parsed body but never the request headers (they carry
      // the Authorization: Token secret). The client-facing message stays
      // generic — the upstream body can carry account/number detail.
      logger?.error({ status, data }, `${generic}: ${parsed}`)
      // A 4xx is a permanent client/validation error — retrying it will never
      // succeed — EXCEPT the recoverable ones, which stay transient so a CallHub
      // blip retries instead of permanently failing (and voiding + emailing) a
      // run: 429 (throttle), 401 (auth — a rotated/expired token recovers on the
      // next attempt), and 408 (request timeout). 403 stays permanent: the
      // generic/deprecated host 403s (see callhub config). Both classes are
      // 502s; the subclass only signals "permanent" to callers that retry.
      // Recoverable by STATUS (the whole class retries) or by BODY (a specific
      // code on an otherwise-permanent status — see RECOVERABLE_4XX_DETAILS).
      const permanent =
        typeof status === 'number' &&
        status >= 400 &&
        status < 500 &&
        !RECOVERABLE_4XX_STATUSES.includes(status) &&
        !isRecoverableBody(data)
      if (permanent) {
        const lowCredit =
          isLowCreditDetail(data?.detail) || isNestedLowCreditError(data)
        throw new CallhubPermanentError(
          customMessage ?? generic,
          { cause: error },
          lowCredit
            ? CALLHUB_LOW_CREDIT_DETAIL
            : typeof data?.detail === 'string'
              ? data.detail
              : undefined,
        )
      }
      // Transient. When the transience came from a recoverable BODY detail (a
      // throttle like over_cps_limit on an otherwise-permanent 400), carry the
      // code so a retrying caller can back off specifically on it; a
      // status-based transient (5xx/429/401/408) has no such code to surface.
      throw isRecoverableBody(data)
        ? new CallhubRecoverableError(
            customMessage ?? generic,
            { cause: error },
            isImportInProgress(data)
              ? CALLHUB_IMPORT_IN_PROGRESS_DETAIL
              : typeof data?.detail === 'string'
                ? data.detail
                : undefined,
          )
        : new BadGatewayException(customMessage ?? generic, { cause: error })
    }

    logger?.error({ err: error }, generic)
    throw new BadGatewayException(customMessage ?? generic, { cause: error })
  }
}
