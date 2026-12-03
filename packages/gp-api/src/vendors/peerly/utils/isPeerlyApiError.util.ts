import { HttpException } from '@nestjs/common'

// What PeerlyErrorHandlingService throws once a vendor call has failed, unless
// the caller asked for its own exception class or message. Background sweeps
// count these per pass to tell "Peerly is down" (several records failing, worth
// a page) from their own failures in the same loop — a Segment or DB error on
// one record must not be reported as a Peerly outage.
const PEERLY_API_ERROR_PREFIX = 'Peerly API error'

export const isPeerlyApiError = (error: unknown): boolean =>
  error instanceof HttpException &&
  error.message.startsWith(PEERLY_API_ERROR_PREFIX)
