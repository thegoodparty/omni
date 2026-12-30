import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS } from 'helpers/analyticsHelper'
import { PRO_UPGRADE_STEP } from '../proUpgradeStep'
import { loadStripe } from '@stripe/stripe-js/pure'
import type { Stripe } from '@stripe/stripe-js'
import PaymentStep from './PaymentStep'
import { useProUpgradeWizard } from './ProUpgradeWizard'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'

const {
  confirmMock,
  checkoutValue,
  errorSnackbar,
  successSnackbar,
  trackEventMock,
} = vi.hoisted(() => {
  const confirmMock = vi.fn()
  return {
    confirmMock,
    checkoutValue: {
      confirm: confirmMock,
      canConfirm: true,
      // $10.00 — the amount the order summary reads from the live session.
      total: {
        total: { minorUnitsAmount: 1000 },
        subtotal: { minorUnitsAmount: 1000 },
      },
      discountAmounts: undefined,
      applyPromotionCode: vi.fn(),
      removePromotionCode: vi.fn(),
    },
    errorSnackbar: vi.fn(),
    successSnackbar: vi.fn(),
    trackEventMock: vi.fn(),
  }
})

// The per-campaign flag decides the checkout; the plan checkout has its own
// spec (PlanPaymentStep.test.tsx), so this file pins the legacy side.
vi.mock('app/shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: false }),
}))

vi.mock('./ProUpgradeWizard', () => ({
  useProUpgradeWizard: vi.fn(),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('helpers/analyticsHelper')>()
  return { ...actual, trackEvent: trackEventMock }
})

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: vi.fn(() => Promise.resolve(null)),
}))

// The Stripe Custom Checkout SDK is the external dependency; everything else
// (provider fetch, the reused CheckoutForm, the order summary, navigation) is
// the real code under test.
vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useCheckout: () => ({ type: 'success', checkout: checkoutValue }),
  PaymentElement: () => <div data-testid="payment-element" />,
}))

vi.mock('@shared/utils/Snackbar', () => ({
  useSnackbar: () => ({ errorSnackbar, successSnackbar }),
}))

vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: vi.fn(),
}))

vi.mock('app/dashboard/shared/smsCutoff/useSmsCompliance', () => ({
  useSmsCompliance: vi.fn(),
}))

const mockUseProUpgradeWizard = vi.mocked(useProUpgradeWizard)
const mockUseSmsCompliance = vi.mocked(useSmsCompliance)
const goToStep = vi.fn()
const goToPreviousStep = vi.fn()

const CHECKOUT_SESSION_ROUTE = 'POST /v1/payments/purchase/checkout-session'

describe('PaymentStep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    confirmMock.mockResolvedValue({ type: 'success' })
    mockUseProUpgradeWizard.mockReturnValue({
      currentStep: 'payment',
      channel: null,
      goToStep,
      goToNextStep: vi.fn(),
      goToPreviousStep,
      exit: vi.fn(),
      complete: vi.fn(),
    })
    mockUseSmsCompliance.mockReturnValue({
      smsCompliance: 'open',
      smsCutoffDate: null,
      generalElectionDate: null,
    })
  })

  it('navigates to the previous step from the footer Back button', () => {
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 200,
      data: { clientSecret: 'cs_test_123' },
    })

    render(<PaymentStep />)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(goToPreviousStep).toHaveBeenCalledTimes(1)
  })

  it('keeps the upgrade layout and Back button while Stripe.js loads', async () => {
    const deferred = Promise.withResolvers<Stripe | null>()
    vi.mocked(loadStripe).mockReturnValueOnce(deferred.promise)
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 200,
      data: { clientSecret: 'cs_test_123' },
    })

    render(<PaymentStep />)

    await waitFor(() =>
      expect(screen.getByText('Pro subscription')).toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    expect(screen.getByText('Complete your upgrade')).toBeInTheDocument()

    deferred.resolve(null)

    expect(
      await screen.findByRole('button', { name: 'Complete upgrade' }),
    ).toBeInTheDocument()
  })

  it('fetches the embedded subscription client secret and mounts the checkout with the order summary', async () => {
    let requestBody: { embedded?: boolean; returnUrl?: string } | undefined
    api.mock(CHECKOUT_SESSION_ROUTE, ({ body }) => {
      requestBody = body
      return { status: 200, data: { clientSecret: 'cs_test_123' } }
    })

    render(<PaymentStep />)

    // The embedded checkout (reused CheckoutForm) only mounts once the session
    // resolves.
    expect(
      await screen.findByRole('button', { name: 'Complete upgrade' }),
    ).toBeInTheDocument()

    expect(requestBody?.embedded).toBe(true)
    expect(requestBody?.returnUrl).toBe(
      `${window.location.origin}/dashboard/pro-upgrade/success`,
    )

    // Order summary reads the live amount from the session, not a hardcode.
    expect(screen.getByText('Pro subscription')).toBeInTheDocument()
    expect(screen.getByText('$10.00/mo')).toBeInTheDocument()

    expect(trackEventMock).toHaveBeenCalledWith(
      EVENTS.ProUpgrade.Compliance.PaymentViewed,
      { plan: 'free' },
    )
  })

  it('confirms the payment and advances to the success step (isPro flips via webhook, not here)', async () => {
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 200,
      data: { clientSecret: 'cs_test_123' },
    })

    render(<PaymentStep />)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Complete upgrade' }),
    )

    await waitFor(() =>
      expect(goToStep).toHaveBeenCalledWith(PRO_UPGRADE_STEP.SUCCESS),
    )
    expect(confirmMock).toHaveBeenCalledWith({ redirect: 'if_required' })
  })

  it('keeps the candidate on the payment form to retry when the payment fails', async () => {
    confirmMock.mockResolvedValue({
      type: 'error',
      error: { message: 'Your card was declined' },
    })
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 200,
      data: { clientSecret: 'cs_test_123' },
    })

    render(<PaymentStep />)

    const submit = await screen.findByRole('button', {
      name: 'Complete upgrade',
    })
    fireEvent.click(submit)

    await waitFor(() => expect(errorSnackbar).toHaveBeenCalled())
    expect(goToStep).not.toHaveBeenCalled()
    // Still on the form — the candidate can fix their card and retry.
    expect(
      screen.getByRole('button', { name: 'Complete upgrade' }),
    ).toBeInTheDocument()
  })

  it('shows a hard error when the checkout session cannot be created', async () => {
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 500,
      data: { error: 'stripe down' },
    })

    render(<PaymentStep />)

    expect(await screen.findByText('Purchase Error')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Complete upgrade' }),
    ).not.toBeInTheDocument()
    expect(goToStep).not.toHaveBeenCalled()
  })

  it('explains a NO_ACTIVE_CAMPAIGN rejection instead of the generic error (ENG-10892)', async () => {
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 400,
      data: {
        message: 'User does not have an active campaign',
        errorCode: 'NO_ACTIVE_CAMPAIGN',
      },
    })

    render(<PaymentStep />)

    expect(
      await screen.findByText(/your campaign is not currently active/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/campaignsuccess@goodparty\.org/i),
    ).toBeInTheDocument()
  })

  it('explains an ALREADY_PRO rejection instead of the generic error', async () => {
    api.mock(CHECKOUT_SESSION_ROUTE, {
      status: 409,
      data: {
        message: 'Campaign already has an active Pro subscription',
        errorCode: 'ALREADY_PRO',
      },
    })

    render(<PaymentStep />)

    expect(
      await screen.findByText(/already have an active pro subscription/i),
    ).toBeInTheDocument()
  })

  describe('verification line under the price', () => {
    const VERIFICATION_LINE =
      'Verification starts when you pay. Texting usually opens 1 to 2 weeks later.'
    const CLOSING_LINE =
      'Finish your upgrade by Oct. 15 to text before your election.'

    const launchFrom = (channel: 'sms' | 'robocall' | null) =>
      mockUseProUpgradeWizard.mockReturnValue({
        currentStep: 'payment',
        channel,
        goToStep,
        goToNextStep: vi.fn(),
        goToPreviousStep,
        exit: vi.fn(),
        complete: vi.fn(),
      })

    const windowIs = (smsCompliance: 'open' | 'closing' | 'closed') =>
      mockUseSmsCompliance.mockReturnValue({
        smsCompliance,
        smsCutoffDate: '2026-10-15',
        generalElectionDate: '2026-11-03',
      })

    beforeEach(() => {
      api.mock(CHECKOUT_SESSION_ROUTE, {
        status: 200,
        data: { clientSecret: 'cs_test_123' },
      })
    })

    it.each(['sms', null] as const)(
      'says verification starts at payment when open (channel %s)',
      (channel) => {
        launchFrom(channel)
        windowIs('open')
        render(<PaymentStep />)

        expect(screen.getByText(VERIFICATION_LINE)).toBeInTheDocument()
        expect(screen.queryByText(CLOSING_LINE)).not.toBeInTheDocument()
      },
    )

    it('names the cutoff in the closing week', () => {
      launchFrom(null)
      windowIs('closing')
      render(<PaymentStep />)

      expect(screen.getByText(CLOSING_LINE)).toBeInTheDocument()
      expect(screen.queryByText(VERIFICATION_LINE)).not.toBeInTheDocument()
    })

    it('says nothing about verification once texting has closed', () => {
      launchFrom('sms')
      windowIs('closed')
      render(<PaymentStep />)

      expect(screen.queryByText(VERIFICATION_LINE)).not.toBeInTheDocument()
      expect(screen.queryByText(CLOSING_LINE)).not.toBeInTheDocument()
    })

    it('leaves the line off for a non-texting launch', () => {
      launchFrom('robocall')
      windowIs('open')
      render(<PaymentStep />)

      expect(screen.queryByText(VERIFICATION_LINE)).not.toBeInTheDocument()
    })
  })
})
