// Stripe reports a failed embedded-checkout payment as `paymentFailed` with an
// optional issuer reason, and its classic errors as a `code` plus sometimes a
// `decline_code`. @stripe/stripe-js types the classic shape only, so the
// checkout shape is read here defensively.
type StripeFailure = {
  message?: string | null
  code?: string | null
  // Classic Stripe errors (a Payment Element load failure included) always
  // declare a category here; the checkout's buyer-facing shape has none.
  type?: string | null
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
 * `paymentFailed`, for an attempt the bank refused. Every other confirm failure
 * is the `AnyBuyerError` shape — `{message, code: null}` — a field the buyer
 * mistyped or a condition Stripe words for them (@stripe/stripe-js
 * `checkout.d.ts`). A null or absent code is therefore the buyer-facing branch,
 * not a defect of ours. Keyed on the shape and never on `message`: Stripe owns
 * that string and can reword it without telling us, and a classifier keyed on
 * it would silently start paging on a typo again (ENG-11836).
 *
 * A codeless failure still has to be typeless. The classic `StripeError` —
 * which is what a Payment Element load failure is, and that load failure also
 * reaches this classifier — always declares a `type` while its `code` is
 * optional, so only the checkout's own buyer-facing shape is codeless *and*
 * typeless. Without that check, a Payment Element that never renders would be
 * filed as the buyer's mistake and stop paging.
 */
export const isBuyerFacingFailure = (error: StripeFailure): boolean =>
  isCardDecline(error) ||
  ((error.code === null || error.code === undefined) &&
    (error.type === null || error.type === undefined))
