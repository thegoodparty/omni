import { BadGatewayException } from '@nestjs/common'

// The 502 a caller gets once a Peerly call has failed and the caller did not
// ask for its own exception class. A subclass rather than a bare
// BadGatewayException so background sweeps can count Peerly failures per pass
// — a Segment or DB error in the same loop must not be reported as a Peerly
// outage — without matching on message text: the message differs per branch
// ("Peerly API error: <body>" when Peerly answered, "Peerly API ERROR" for
// timeouts, connection failures and 5xx without a body), the class does not.
export class PeerlyApiException extends BadGatewayException {}

export const isPeerlyApiError = (error: unknown): boolean =>
  error instanceof PeerlyApiException
