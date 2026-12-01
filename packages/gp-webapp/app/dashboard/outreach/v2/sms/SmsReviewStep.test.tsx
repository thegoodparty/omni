import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { http, HttpResponse } from 'msw'
import { render } from 'helpers/test-utils/render'
import { mswServer } from 'helpers/test-utils/api-mocking'
import { FOLLOW_UP_NOTE, SmsReviewStep } from './SmsReviewStep'

// What the mocked Stripe form reports as its live total once mounted; null
// means Stripe has not priced the session yet. `providerError` stands in for
// the session provider's error slot, which the real CheckoutForm sets
// alongside its onError callback.
const { live, providerError } = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const providerError = {
    value: null as string | null,
    set: (next: string | null) => {
      providerError.value = next
      listeners.forEach((notify) => notify())
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
  return { live: { dollars: null as number | null }, providerError }
})

// The session gp-api priced and the campaign's free-texts offer. A hold
// prices the undiscounted count; an immediate charge has the offer off.
const checkout = vi.hoisted(() => ({
  amount: 1197.42,
  isHold: false,
  hasFreeTextsOffer: false,
}))

const DECLINE = 'Your card has insufficient funds. Try a different card.'

vi.mock('app/dashboard/purchase/components/CheckoutPayment', async () => {
  const { useEffect } = await import('react')
  const CheckoutPaymentStub = ({
    onTotalChange,
    onPaymentSuccess,
    onPaymentError,
  }: {
    onTotalChange?: (dollars: number) => void
    onPaymentSuccess?: (sessionId: string) => void | Promise<void>
    onPaymentError?: (message: string) => void
  }) => {
    useEffect(() => {
      if (live.dollars !== null) onTotalChange?.(live.dollars)
    }, [onTotalChange])
    // Mirrors CheckoutForm: every error sets the provider's error and then
    // calls onError; the card is confirmed, then onSuccess runs, and
    // anything it throws reaches the same onError a decline does.
    const fail = (message: string) => {
      providerError.set(message)
      onPaymentError?.(message)
    }
    const complete = async () => {
      try {
        await onPaymentSuccess?.('cs_test')
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err))
      }
    }
    return (
      <div data-testid="checkout-payment">
        <button type="button" onClick={() => fail(DECLINE)}>
          Decline the card
        </button>
        <button type="button" onClick={() => void complete()}>
          Complete purchase
        </button>
      </div>
    )
  }
  return { default: CheckoutPaymentStub }
})

vi.mock(
  'app/dashboard/purchase/components/CheckoutSessionProvider',
  async () => {
    const { useSyncExternalStore } = await import('react')
    return {
      useCheckoutSession: () => ({
        checkoutSession: {
          id: 'cs_test',
          clientSecret: 'secret',
          amount: checkout.amount,
          isHold: checkout.isHold,
        },
        error: useSyncExternalStore(
          providerError.subscribe,
          () => providerError.value,
        ),
        setError: providerError.set,
        fetchClientSecret: vi.fn().mockResolvedValue('secret'),
      }),
    }
  },
)

const credit = vi.hoisted(() => ({ enabled: false, cents: 0 }))

vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({
    ready: true,
    enabled: credit.enabled,
  }),
}))

vi.mock('app/dashboard/shared/membership/deriveMembershipState', () => ({
  usePlan: () => ({ creditCents: credit.cents }),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [{ hasFreeTextsOffer: checkout.hasFreeTextsOffer }],
}))

const renderStep = (
  overrides: Partial<ComponentProps<typeof SmsReviewStep>> = {},
) =>
  render(
    <SmsReviewStep
      isServe={false}
      name="GOTV blast"
      audienceName="Everybody"
      sendAt={new Date('2026-10-29T13:00:00Z')}
      timeZone="America/New_York"
      composedMessage="Hi {first_name}, vote early."
      imagePreviewUrl={null}
      contactCount={34212}
      pricePerContact={0.035}
      outreachId={83518}
      phoneListBuildId={null}
      excludedOptedOutCount={0}
      excludedDuplicatePhoneCount={0}
      preparing={false}
      prepareError={false}
      onComplete={vi.fn()}
      {...overrides}
    />,
  )

beforeEach(() => {
  live.dollars = null
  providerError.value = null
  checkout.amount = 1197.42
  checkout.isHold = false
  checkout.hasFreeTextsOffer = false
  credit.enabled = false
  credit.cents = 0
})

describe('SmsReviewStep totals', () => {
  it('shows the session amount until Stripe has priced the session', async () => {
    renderStep()

    expect(await screen.findByText('$1,197.42 due today')).toBeInTheDocument()
    expect(screen.getByText('$1,197.42')).toBeInTheDocument()
  })

  it('shows the discounted total in the summary and the due-today note once a promo applies', async () => {
    live.dollars = 847.42

    renderStep()

    expect(await screen.findByText('$847.42 due today')).toBeInTheDocument()
    expect(screen.getByText('$847.42')).toBeInTheDocument()
    expect(screen.queryByText('$1,197.42')).not.toBeInTheDocument()
  })
})

describe('SmsReviewStep pay-before-ready ceiling copy', () => {
  it('states the total as a ceiling when the price is an estimate (hold billing)', async () => {
    renderStep({ priceIsCeiling: true })

    expect(await screen.findByText('Up to $1,197.42')).toBeInTheDocument()
    expect(
      screen.getByText(/Charged for your reachable list, up to this amount\./),
    ).toBeInTheDocument()
    // Not the flat-charge vocabulary.
    expect(screen.queryByText('$1,197.42 due today')).not.toBeInTheDocument()
  })

  it('states the discounted ceiling once a promo applies to the hold', async () => {
    live.dollars = 847.42

    renderStep({ priceIsCeiling: true })

    expect(await screen.findByText('Up to $847.42')).toBeInTheDocument()
    expect(screen.getByText('$847.42')).toBeInTheDocument()
    expect(screen.queryByText('Up to $1,197.42')).not.toBeInTheDocument()
  })

  it('completes through the paid path when a promo covers the whole hold', async () => {
    live.dollars = 0
    const onComplete = vi.fn()
    let completedSessionId: string | null = null
    mswServer.use(
      http.post(
        '/api/v1/payments/purchase/complete-checkout-session',
        async ({ request }) => {
          const body = (await request.json()) as { checkoutSessionId: string }
          completedSessionId = body.checkoutSessionId
          return HttpResponse.json({ alreadyProcessed: false })
        },
      ),
    )

    renderStep({ priceIsCeiling: true, onComplete })

    expect(await screen.findByText('Up to $0.00')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Complete purchase' }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(true, false))
    expect(completedSessionId).toBe('cs_test')
  })

  it('tells the flow the card was only authorized when the session is a hold', async () => {
    live.dollars = 0
    checkout.isHold = true
    const onComplete = vi.fn()
    mswServer.use(
      http.post('/api/v1/payments/purchase/complete-checkout-session', () =>
        HttpResponse.json({ alreadyProcessed: false }),
      ),
    )

    renderStep({ priceIsCeiling: true, onComplete })

    expect(await screen.findByText('Up to $0.00')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Complete purchase' }))

    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(true, true))
  })

  it('states a flat due-today charge when the price is exact (default)', async () => {
    renderStep()

    expect(await screen.findByText('$1,197.42 due today')).toBeInTheDocument()
    expect(screen.queryByText('Up to $1,197.42')).not.toBeInTheDocument()
  })
})

// 34,212 texts at $0.035 is $1,197.42; the 5,000 free texts are $175.00.
describe('SmsReviewStep free texts', () => {
  it('takes the free texts off a hold, which prices the undiscounted count', async () => {
    checkout.hasFreeTextsOffer = true
    checkout.isHold = true

    renderStep()

    expect(await screen.findByText('$1,022.42 due today')).toBeInTheDocument()
    expect(screen.getByText('$1,022.42')).toBeInTheDocument()
    expect(screen.getByText('\u2212$175.00')).toBeInTheDocument()
    expect(screen.queryByText('$1,197.42')).not.toBeInTheDocument()
    expect(
      screen.getByText('Your bank may show a temporary hold of $1,197.42.'),
    ).toBeInTheDocument()
  })

  it('states the discounted ceiling when paying before the list is ready', async () => {
    checkout.hasFreeTextsOffer = true
    checkout.isHold = true

    renderStep({ priceIsCeiling: true })

    expect(await screen.findByText('Up to $1,022.42')).toBeInTheDocument()
  })

  it('takes the free texts off the promo-discounted hold', async () => {
    checkout.hasFreeTextsOffer = true
    checkout.isHold = true
    live.dollars = 598.71

    renderStep()

    expect(await screen.findByText('$423.71 due today')).toBeInTheDocument()
    expect(screen.getByText('$423.71')).toBeInTheDocument()
    expect(
      screen.getByText('Your bank may show a temporary hold of $598.71.'),
    ).toBeInTheDocument()
  })

  it('never shows a negative total when a promo covers most of the hold', async () => {
    checkout.hasFreeTextsOffer = true
    checkout.isHold = true
    live.dollars = 100

    renderStep()

    expect(await screen.findByText('$0.00 due today')).toBeInTheDocument()
  })

  it('does not take the free texts off twice on an immediate charge', async () => {
    checkout.hasFreeTextsOffer = true
    checkout.amount = 1022.42

    renderStep()

    expect(await screen.findByText('$1,022.42 due today')).toBeInTheDocument()
    expect(screen.getByText('\u2212$175.00')).toBeInTheDocument()
    expect(screen.queryByText('$847.42')).not.toBeInTheDocument()
    expect(screen.queryByText(/temporary hold/)).not.toBeInTheDocument()
  })

  it('does not mention a larger hold when the hold is the total', async () => {
    checkout.isHold = true

    renderStep({ priceIsCeiling: true })

    expect(await screen.findByText('Up to $1,197.42')).toBeInTheDocument()
    expect(screen.queryByText(/temporary hold/)).not.toBeInTheDocument()
  })

  it('takes the free texts off the estimate in the read-only summary', () => {
    checkout.hasFreeTextsOffer = true

    renderStep({ readOnlySummary: true })

    expect(screen.getByText('$1,022.42')).toBeInTheDocument()
  })
})

describe('SmsReviewStep card declines', () => {
  it('keeps the payment form and shows the decline reason instead of an initialization error', async () => {
    renderStep()
    await screen.findByTestId('checkout-payment')

    fireEvent.click(screen.getByRole('button', { name: 'Decline the card' }))

    expect(await screen.findByText(DECLINE)).toBeInTheDocument()
    expect(screen.getByTestId('checkout-payment')).toBeInTheDocument()
    expect(
      screen.queryByText('Failed to initialize purchase'),
    ).not.toBeInTheDocument()
    expect(screen.getByText('$1,197.42')).toBeInTheDocument()
  })

  it('clears the decline alert once a retry goes through', async () => {
    mswServer.use(
      http.post('/api/v1/payments/purchase/complete-checkout-session', () =>
        HttpResponse.json({}),
      ),
    )
    // The success transition is whatever the flow does after completion; a
    // promise that never settles keeps the step on screen during it.
    renderStep({ onComplete: () => new Promise<void>(() => undefined) })
    await screen.findByTestId('checkout-payment')
    fireEvent.click(screen.getByRole('button', { name: 'Decline the card' }))
    expect(await screen.findByText(DECLINE)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Complete purchase' }))

    await waitFor(() =>
      expect(screen.queryByText(DECLINE)).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('checkout-payment')).toBeInTheDocument()
  })

  it('shows the purchase error, not the card decline, when completion fails after the charge', async () => {
    mswServer.use(
      http.post('/api/v1/payments/purchase/complete-checkout-session', () =>
        HttpResponse.json(
          { statusCode: 500, message: 'Internal server error' },
          { status: 500 },
        ),
      ),
    )
    renderStep()
    await screen.findByTestId('checkout-payment')

    fireEvent.click(screen.getByRole('button', { name: 'Complete purchase' }))

    expect(
      await screen.findByText('Failed to initialize purchase'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText("Your payment didn't go through"),
    ).not.toBeInTheDocument()
    expect(screen.queryByTestId('checkout-payment')).not.toBeInTheDocument()
  })
})

describe('SmsReviewStep follow-up', () => {
  it("shows a priority text's follow-up beside the send date", async () => {
    renderStep({
      isServe: true,
      timeZone: undefined,
      contactCount: 600,
      followUp: { count: 300, sendAt: new Date(2026, 10, 3) },
    })

    expect(await screen.findByText('Follow-up')).toBeInTheDocument()
    expect(screen.getByText(/^300 on /)).toBeInTheDocument()
    expect(screen.getByText('600')).toBeInTheDocument()
    expect(screen.getByText(FOLLOW_UP_NOTE)).toBeInTheDocument()
  })

  it('shows no follow-up on an ordinary text', async () => {
    renderStep()

    await screen.findByText('Send date')
    expect(screen.queryByText('Follow-up')).not.toBeInTheDocument()
    expect(screen.queryByText(FOLLOW_UP_NOTE)).not.toBeInTheDocument()
  })
})

describe('SmsReviewStep message preview', () => {
  it('shows the message on the phone, with a sample first name, on Win', async () => {
    renderStep({ phonePreview: { senderName: 'Rivera for Council' } })

    fireEvent.click(
      await screen.findByRole('button', { name: 'Preview message' }),
    )

    const thread = screen.getByRole('region', { name: 'Message preview' })
    expect(thread).toHaveTextContent(/Hi \w+, vote early\./)
    expect(thread).not.toHaveTextContent('{first_name}')
    expect(screen.getByText('Rivera for Council')).toBeInTheDocument()
  })

  it('keeps the plain bubble without a phone preview', async () => {
    renderStep({ isServe: true, timeZone: undefined })

    fireEvent.click(
      await screen.findByRole('button', { name: 'Preview message' }),
    )

    expect(
      screen.queryByRole('region', { name: 'Message preview' }),
    ).not.toBeInTheDocument()
  })
})

// 2,400 texts at $0.035 is $84.00.
describe('SmsReviewStep outreach credit', () => {
  beforeEach(() => {
    credit.enabled = true
  })

  it('covers the whole send with one credit row and no footnote', async () => {
    credit.cents = 17500
    checkout.amount = 0

    renderStep({ contactCount: 2400 })

    expect(
      await screen.findByRole('heading', { name: 'Review and pay' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Review your details and pay.')).toBeInTheDocument()
    expect(screen.getByText('$84.00')).toBeInTheDocument()
    expect(
      screen.getByText('Outreach credit ($91.00 left after)'),
    ).toBeInTheDocument()
    expect(screen.getByText('\u2212$84.00')).toBeInTheDocument()
    expect(screen.getByText('$0.00')).toBeInTheDocument()
    expect(screen.queryByText(/credit left after it sends/)).toBeNull()
    expect(screen.queryByText(/From your/)).toBeNull()
  })

  it('keeps the credit row when nothing is left after', async () => {
    credit.cents = 8400
    checkout.amount = 0

    renderStep({ contactCount: 2400 })

    expect(
      await screen.findByText('Outreach credit ($0.00 left after)'),
    ).toBeInTheDocument()
  })

  it('keeps the schedule button in the body without a footer', async () => {
    credit.cents = 17500
    checkout.amount = 0

    renderStep({ contactCount: 2400 })

    expect(
      await screen.findByRole('button', { name: 'Schedule outreach' }),
    ).toBeInTheDocument()
  })

  it('hands a free send to the footer as Schedule outreach', async () => {
    credit.cents = 17500
    checkout.amount = 0
    const onComplete = vi.fn().mockResolvedValue(undefined)
    const onFooterCtaChange = vi.fn()
    mswServer.use(
      http.post('/api/v1/payments/purchase/complete-free-purchase', () =>
        HttpResponse.json({}),
      ),
    )

    renderStep({ contactCount: 2400, onComplete, onFooterCtaChange })

    await waitFor(() =>
      expect(onFooterCtaChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Schedule outreach' }),
      ),
    )
    expect(
      screen.queryByRole('button', { name: 'Schedule outreach' }),
    ).toBeNull()

    onFooterCtaChange.mock.lastCall?.[0].onClick()
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(false))
  })

  it('hands a paid send to the footer as Complete purchase, payment before preview, no due-today alert', async () => {
    credit.cents = 2750
    checkout.amount = 56.5
    const onFooterCtaChange = vi.fn()

    renderStep({ contactCount: 2400, onFooterCtaChange })

    await waitFor(() =>
      expect(onFooterCtaChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Complete purchase' }),
      ),
    )
    expect(
      screen.getByText('Outreach credit ($0.00 left after)'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/due today/)).toBeNull()
    expect(screen.queryByText(/One-time charge/)).toBeNull()
    const payment = screen.getByTestId('checkout-payment')
    const preview = screen.getByRole('button', { name: 'Preview message' })
    expect(
      payment.compareDocumentPosition(preview) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('submits the pay form from the footer button', async () => {
    credit.cents = 2750
    checkout.amount = 56.5
    const onFooterCtaChange = vi.fn()
    const form = document.createElement('form')
    form.id = 'sms-review-pay-form'
    const requestSubmit = vi.fn()
    form.requestSubmit = requestSubmit
    document.body.appendChild(form)

    renderStep({ contactCount: 2400, onFooterCtaChange })

    await waitFor(() =>
      expect(onFooterCtaChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: 'Complete purchase' }),
      ),
    )
    onFooterCtaChange.mock.lastCall?.[0].onClick()
    expect(requestSubmit).toHaveBeenCalledTimes(1)
    form.remove()
  })

  it('titles a free send the same way as a paid one', async () => {
    credit.cents = 17500
    checkout.amount = 0

    renderStep({ contactCount: 2400 })

    expect(
      await screen.findByRole('heading', { name: 'Review and pay' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Review and send')).toBeNull()
  })

  it('charges the card for what the credit does not cover', async () => {
    credit.cents = 4200
    checkout.amount = 42

    renderStep({ contactCount: 2400 })

    expect(await screen.findByText('$42.00')).toBeInTheDocument()
    expect(screen.getByText('\u2212$42.00')).toBeInTheDocument()
    expect(screen.queryByText(/credit left after it sends/)).toBeNull()
  })

  it('takes the whole balance off a send that is bigger than it', async () => {
    credit.cents = 17500
    checkout.amount = 175

    renderStep({ contactCount: 10000 })

    expect(await screen.findByText('$350.00')).toBeInTheDocument()
    expect(screen.getByText('\u2212$175.00')).toBeInTheDocument()
    expect(screen.getByText('$175.00')).toBeInTheDocument()
  })

  it('states the hold only through the total, with no bank hold note', async () => {
    credit.cents = 4200
    checkout.amount = 84
    checkout.isHold = true

    renderStep({ contactCount: 2400 })

    expect(await screen.findByText('$42.00')).toBeInTheDocument()
    expect(screen.queryByText(/temporary hold/)).toBeNull()
  })

  it('shows no credit rows when the balance is empty', async () => {
    checkout.amount = 84

    renderStep({ contactCount: 2400 })

    expect(await screen.findByText('Cost')).toBeInTheDocument()
    expect(screen.queryByText(/outreach credit/i)).toBeNull()
  })

  it('leaves the free-texts campaign on its own rows', async () => {
    credit.cents = 17500
    checkout.hasFreeTextsOffer = true
    checkout.amount = 1022.42

    renderStep()

    expect(await screen.findByText('$1,022.42 due today')).toBeInTheDocument()
    expect(screen.queryByText(/Outreach credit \(/)).not.toBeInTheDocument()
  })

  it('shows no credit rows with the flag off', async () => {
    credit.enabled = false
    credit.cents = 17500
    checkout.amount = 84

    renderStep({ contactCount: 2400 })

    expect(await screen.findByText('$84.00 due today')).toBeInTheDocument()
    expect(screen.queryByText(/Outreach credit \(/)).not.toBeInTheDocument()
    expect(screen.getByText('Review & pay')).toBeInTheDocument()
  })
})
