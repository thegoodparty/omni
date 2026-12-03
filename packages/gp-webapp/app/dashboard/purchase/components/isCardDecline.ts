// Stripe reports a failed embedded-checkout payment as `paymentFailed` with an
// optional issuer reason, and its classic errors as a `code` plus sometimes a
// `decline_code`. @stripe/stripe-js types the classic shape only, so the
// checkout shape is read here defensively.
type StripeFailure = {
  message?: string | null
  code?: string | null
  decline_code?: string | null
  paymentFailed?: { declineCode?: string | null } | null
}

// Codes Stripe returns when the customer's payment method cannot be charged for
// a reason the customer can fix.
const CARD_DECLINE_CODES = new Set([
  'card_declined',
  'expired_card',
  'incorrect_cvc',
  'insufficient_funds',
  'authentication_failure',
])

/**
 * Whether a Stripe failure is the customer's card being declined, rather than
 * something wrong with our integration. A decline is an expected outcome of
 * taking payment: the customer retries with another card and nothing in our
 * code changes it. Reporting it as a client exception put every decline in the
 * exception stream the new-error alert pages on, indistinguishable from a
 * defect we shipped (ENG-11776).
 *
 * `code === 'paymentFailed'` is the embedded checkout's code for an attempt the
 * bank refused; its `paymentFailed.declineCode` is null when the issuer gives no
 * reason, so the code alone decides it.
 */
export const isCardDecline = (error: StripeFailure): boolean =>
  error.code === 'paymentFailed' ||
  (typeof error.code === 'string' && CARD_DECLINE_CODES.has(error.code)) ||
  typeof error.decline_code === 'string'

/**
 * Whether a Stripe confirm failure is one Stripe wrote for the buyer to act on,
 * rather than something wrong with our integration.
 *
 * The embedded checkout contract declares exactly one failure code,
 * `paymentFailed`, for an attempt the bank refused. Every other failure is the
 * `AnyBuyerError` shape — `{message, code: null}` — a field the buyer mistyped
 * or a condition Stripe words for them (@stripe/stripe-js `checkout.d.ts`). A
 * null or absent code is therefore the buyer-facing branch, not a defect of
 * ours. Keyed on the shape and never on `message`: Stripe owns that string and
 * can reword it without telling us, and a classifier keyed on it would silently
 * start paging on a typo again (ENG-11836).
 */
export const isBuyerFacingFailure = (error: StripeFailure): boolean =>
  isCardDecline(error) || error.code === null || error.code === undefined
