import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { PaymentHoldCard } from './PaymentHoldCard'
import { STRIPE_LOAD_FAILED_MESSAGE } from 'app/dashboard/shared/stripe/useStripeLoader'

const loadStripeMock = vi.hoisted(() => vi.fn())

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: (...args: unknown[]) => loadStripeMock(...args),
}))

vi.mock('@stripe/react-stripe-js', async () => {
  const { useEffect } = await import('react')
  const PaymentElement = ({ onReady }: { onReady?: () => void }) => {
    useEffect(() => {
      onReady?.()
    }, [onReady])
    return <div data-testid="payment-element" />
  }
  return {
    Elements: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="stripe-elements">{children}</div>
    ),
    PaymentElement,
    useStripe: () => ({ confirmSetup: vi.fn() }),
    useElements: () => ({}),
  }
})

const onOutcome = vi.fn()

beforeEach(() => {
  onOutcome.mockReset()
  api.mock('POST /v1/outreach/holds/card-intent', {
    status: 200,
    data: { clientSecret: 'seti_secret_1' },
  })
})

describe('PaymentHoldCard Stripe load failure', () => {
  it('shows an error instead of an uncaught rejection and retries', async () => {
    loadStripeMock
      .mockRejectedValueOnce(new Error('Failed to load Stripe.js'))
      .mockResolvedValueOnce(null)

    render(
      <PaymentHoldCard
        mode="win"
        outreachId={7}
        submitLabel="Save card"
        onOutcome={onOutcome}
      />,
    )

    expect(
      await screen.findByText(STRIPE_LOAD_FAILED_MESSAGE),
    ).toBeInTheDocument()
    expect(loadStripeMock).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByTestId('payment-element')).toBeInTheDocument()
    expect(loadStripeMock).toHaveBeenCalledTimes(2)
  })
})
