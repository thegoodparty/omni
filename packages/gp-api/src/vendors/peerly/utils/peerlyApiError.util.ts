import { BadGatewayException } from '@nestjs/common'

// The 502 a caller gets once a Peerly call has failed and the caller did not
// ask for its own exception class. A subclass rather than a bare
// BadGatewayException so background sweeps can count Peerly failures per pass
// — a Segment or DB error in the same loop must not be reported as a Peerly
// outage — without matching on message text: the message differs per branch
// ("Peerly API error: <body>" when Peerly answered, "Peerly API ERROR" for
// timeouts, connection failures and 5xx without a body), the class does not.
export class PeerlyApiException extends BadGatewayException {}

// A failed read of the idempotency probe that precedes the 10DLC brand writes
// (`submitCampaignVerifyTokenToBrand`). Its own class because a caller treats
// it differently from a failed write: nothing has been sent to the vendor yet,
// so a sweep skips the record and re-reads it on the next pass instead of
// parking it in `error`, and counts it as a background read on the pass total.
// Still a `PeerlyApiException`, so `isPeerlyApiError` matches it too.
export class PeerlyBrandProbeException extends PeerlyApiException {}

export const isPeerlyApiError = (error: unknown): boolean =>
  error instanceof PeerlyApiException
