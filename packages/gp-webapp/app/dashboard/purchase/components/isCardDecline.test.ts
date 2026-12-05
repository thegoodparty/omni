import { describe, expect, it } from 'vitest'
import { isBuyerFacingFailure, isCardDecline } from './isCardDecline'

describe('isCardDecline', () => {
  it('treats the embedded checkout payment-failed code as a decline', () => {
    expect(
      isCardDecline({
        code: 'paymentFailed',
        paymentFailed: { declineCode: 'generic_decline' },
      }),
    ).toBe(true)
  })

  it('treats payment-failed with no issuer reason as a decline', () => {
    expect(
      isCardDecline({
        code: 'paymentFailed',
        paymentFailed: { declineCode: null },
      }),
    ).toBe(true)
  })

  it.each([
    'card_declined',
    'expired_card',
    'incorrect_cvc',
    'insufficient_funds',
    'authentication_failure',
  ])('treats the %s card code as a decline', (code) => {
    expect(isCardDecline({ code })).toBe(true)
  })

  it('treats any issuer decline code as a decline', () => {
    expect(
      isCardDecline({ code: 'card_error', decline_code: 'do_not_honor' }),
    ).toBe(true)
  })

  it('does not treat an integration failure as a decline', () => {
    expect(
      isCardDecline({
        code: 'api_error',
        message: 'An unknown error occurred.',
      }),
    ).toBe(false)
  })

  it('does not treat a failure with no Stripe code as a decline', () => {
    expect(
      isCardDecline({ message: 'Afterpay needs a billing address.' }),
    ).toBe(false)
  })
})

describe('isBuyerFacingFailure', () => {
  it('treats a codeless failure Stripe words for the buyer as theirs', () => {
    // Stripe's AnyBuyerError shape: a message and no code at all. Filed as an
    // exception, a mistyped card security code paged a human (ENG-11836).
    expect(
      isBuyerFacingFailure({
        message: 'Your security code is incomplete.',
        code: null,
      }),
    ).toBe(true)
  })

  it('treats a failure with no code property as buyer-facing', () => {
    expect(
      isBuyerFacingFailure({ message: 'Afterpay needs a billing address.' }),
    ).toBe(true)
  })

  it.each([
    {
      code: 'paymentFailed',
      paymentFailed: { declineCode: 'generic_decline' },
    },
    { code: 'card_declined' },
    { code: 'card_error', decline_code: 'do_not_honor' },
  ])('treats the decline %o as buyer-facing', (error) => {
    expect(isBuyerFacingFailure(error)).toBe(true)
  })

  it('keeps a typed codeless Stripe error out of the buyer-facing branch', () => {
    // A Payment Element load failure is a classic StripeError: no code, but a
    // required `type`. Treated as the buyer's, a Payment Element that never
    // renders would stop paging.
    expect(
      isBuyerFacingFailure({
        type: 'api_connection_error',
        message: 'Failed to load Stripe.js',
      }),
    ).toBe(false)
  })

  it('keeps a coded integration failure out of the buyer-facing branch', () => {
    expect(
      isBuyerFacingFailure({
        code: 'api_error',
        message: 'An unknown error occurred.',
      }),
    ).toBe(false)
  })
})
