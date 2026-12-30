import { describe, it, expect, vi, beforeEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import { mswServer } from 'helpers/test-utils/api-mocking'
import { PRO_UPGRADE_STEP } from '../proUpgradeStep'
import PaymentStep from './PaymentStep'
import { useProUpgradeWizard } from './ProUpgradeWizard'
import { useProUpgradeCarry } from './proUpgradeCarryContext'
import { usePlan } from 'app/dashboard/shared/membership/deriveMembershipState'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'

const { confirmMock, checkoutValue, flag } = vi.hoisted(() => {
  const confirmMock = vi.fn()
  return {
    confirmMock,
    flag: { ready: true, enabled: true },
    checkoutValue: {
      confirm: confirmMock,
      canConfirm: true,
      total: {
        total: { minorUnitsAmount: 29900 },
        subtotal: { minorUnitsAmount: 29900 },
        taxExclusive: { minorUnitsAmount: 0 },
      },
      discountAmounts: undefined as
        | undefined
        | { promotionCode: string; minorUnitsAmount: number }[],
      applyPromotionCode: vi.fn(),
      removePromotionCode: vi.fn(),
    },
  }
})

vi.mock('app/shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => flag,
}))
vi.mock('./ProUpgradeWizard', () => ({ useProUpgradeWizard: vi.fn() }))
vi.mock('./proUpgradeCarryContext', () => ({ useProUpgradeCarry: vi.fn() }))
vi.mock('app/dashboard/shared/membership/deriveMembershipState', () => ({
  usePlan: vi.fn(),
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [{ id: 42 }],
}))
vi.mock('app/dashboard/shared/smsCutoff/useSmsCompliance', () => ({
  useSmsCompliance: vi.fn(),
}))
vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: vi.fn(() => Promise.resolve(null)),
}))
vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useCheckout: () => ({ type: 'success', checkout: checkoutValue }),
  PaymentElement: () => <div data-testid="payment-element" />,
  ExpressCheckoutElement: () => <div data-testid="express-element" />,
  BillingAddressElement: () => <div data-testid="billing-address-element" />,
}))
vi.mock('@shared/utils/Snackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: vi.fn(), successSnackbar: vi.fn() }),
}))
vi.mock('@shared/observability/reportClientError', () => ({
  reportClientError: vi.fn(),
}))
vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

const CREATE_URL = '/api/v1/payments/purchase/create-checkout-session'
const COMPLETE_URL = '/api/v1/payments/purchase/complete-checkout-session'
const SUBSCRIPTION_URL = '/api/v1/payments/purchase/checkout-session'

const goToStep = vi.fn()
const markFromPro = vi.fn()

const setup = ({
  plan,
  held,
  legacyPro = false,
}: {
  plan: 'pro' | 'team' | null
  held: 'free' | 'pro'
  // A $10/month subscriber from before the plan columns: usePlan reads them as
  // pro, but the plan columns, which gp-api prices on, still say free.
  legacyPro?: boolean
}): void => {
  vi.mocked(useProUpgradeWizard).mockReturnValue({
    currentStep: 'payment',
    channel: null,
    goToStep,
    goToNextStep: vi.fn(),
    goToPreviousStep: vi.fn(),
    exit: vi.fn(),
    complete: vi.fn(),
  })
  vi.mocked(useProUpgradeCarry).mockReturnValue({
    plan,
    returnTo: null,
    backTo: null,
    fromPro: false,
    markFromPro,
  })
  vi.mocked(usePlan).mockReturnValue({
    plan: legacyPro ? 'pro' : held,
    heldPlan: held,
    isPaid: legacyPro || held !== 'free',
    onSubscription: false,
    onOneTimePlan: false,
    planEndsAt: null,
    creditCents: 0,
  })
}

describe('PaymentStep with per-campaign pricing on', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    confirmMock.mockResolvedValue({ type: 'success' })
    checkoutValue.total.total.minorUnitsAmount = 29900
    checkoutValue.total.taxExclusive.minorUnitsAmount = 0
    checkoutValue.discountAmounts = undefined
    checkoutValue.applyPromotionCode.mockResolvedValue({ type: 'success' })
    vi.mocked(useSmsCompliance).mockReturnValue({
      smsCompliance: 'open',
      smsCutoffDate: null,
      generalElectionDate: null,
    })
  })

  it('creates a PLAN session for the campaign and never touches the subscription session', async () => {
    setup({ plan: 'pro', held: 'free' })
    let body: Record<string, unknown> | undefined
    let subscriptionHits = 0
    mswServer.use(
      http.post(CREATE_URL, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({
          id: 'cs_1',
          clientSecret: 'cs_1_secret_x',
          amount: 299,
        })
      }),
      http.post(SUBSCRIPTION_URL, () => {
        subscriptionHits += 1
        return HttpResponse.json({}, { status: 410 })
      }),
    )

    render(<PaymentStep />)

    expect(
      await screen.findByRole('button', { name: 'Pay $299' }),
    ).toBeInTheDocument()
    expect(body).toMatchObject({
      type: 'PLAN',
      metadata: { campaignId: 42, plan: 'pro' },
    })
    expect(subscriptionHits).toBe(0)
    expect(body?.returnUrl).toBe(
      `${window.location.origin}/dashboard/pro-upgrade/success?plan=pro`,
    )
    expect(
      screen.getByText('Pro is $299 for your whole campaign.'),
    ).toBeInTheDocument()
    // Design: verification is an info Alert, split into title and detail.
    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('Verification starts when you pay.')
    expect(notice).toHaveTextContent(
      'Texting usually opens 1 to 2 weeks later.',
    )
    expect(
      screen.getByText(
        'Secure payment through Stripe. One payment, no subscription.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Pro plan with $175 outreach credit'),
    ).toBeInTheDocument()
  })

  it('shows the Pro to Team breakdown and charges the difference', async () => {
    setup({ plan: 'team', held: 'pro' })
    checkoutValue.total.total.minorUnitsAmount = 10000
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_2', clientSecret: 'cs_2_secret_x' }),
      ),
    )

    render(<PaymentStep />)

    expect(
      await screen.findByRole('button', { name: 'Pay $100' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('You only pay the difference from Pro.'),
    ).toBeInTheDocument()
    expect(screen.getByText('$399.00')).toBeInTheDocument()
    expect(screen.getByText('Pro, already paid')).toBeInTheDocument()
    expect(screen.getByText('−$299.00')).toBeInTheDocument()
    expect(screen.getByText('$100.00')).toBeInTheDocument()
    // Verification already started when they bought Pro.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('charges a legacy subscriber the full Team price with no Pro credit', async () => {
    setup({ plan: 'team', held: 'free', legacyPro: true })
    checkoutValue.total.total.minorUnitsAmount = 39900
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_3', clientSecret: 'cs_3_secret_x' }),
      ),
    )

    render(<PaymentStep />)

    expect(
      await screen.findByRole('button', { name: 'Pay $399' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Pro, already paid')).not.toBeInTheDocument()
    expect(
      screen.queryByText('You only pay the difference from Pro.'),
    ).not.toBeInTheDocument()
  })

  it('keeps the texting-closing warning instead of the info Alert near the cutoff', async () => {
    setup({ plan: 'pro', held: 'free' })
    vi.mocked(useSmsCompliance).mockReturnValue({
      smsCompliance: 'closing',
      smsCutoffDate: '2026-12-01',
      generalElectionDate: null,
    })
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_4', clientSecret: 'cs_4_secret_x' }),
      ),
    )

    render(<PaymentStep />)

    await screen.findByRole('button', { name: /^Pay / })
    expect(
      screen.getByText(/Finish your upgrade by Dec\. 1/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('completes the session and goes to success, marking a Pro to Team upgrade', async () => {
    setup({ plan: 'team', held: 'pro' })
    let completed: unknown
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_3', clientSecret: 'cs_3_secret_x' }),
      ),
      http.post(COMPLETE_URL, async ({ request }) => {
        completed = await request.json()
        return HttpResponse.json({ success: true })
      }),
    )

    render(<PaymentStep />)
    fireEvent.click(await screen.findByRole('button', { name: /^Pay / }))

    await waitFor(() =>
      expect(goToStep).toHaveBeenCalledWith(PRO_UPGRADE_STEP.SUCCESS),
    )
    expect(completed).toEqual({ checkoutSessionId: 'cs_3' })
    expect(markFromPro).toHaveBeenCalled()
  })

  it.each([
    ['ALREADY_ON_PLAN', 409, 'Your campaign already has this plan.'],
    [
      'NOT_CAMPAIGN_OWNER',
      403,
      'Only the campaign owner can change the plan. Ask the owner to upgrade.',
    ],
  ])('shows %s inline instead of crashing', async (errorCode, status, text) => {
    setup({ plan: 'pro', held: 'free' })
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ errorCode, message: 'no' }, { status }),
      ),
    )

    render(<PaymentStep />)

    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(goToStep).not.toHaveBeenCalled()
  })

  it('draws wallets above the methods and moves the promo box to a link under Total', async () => {
    setup({ plan: 'pro', held: 'free' })
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_4', clientSecret: 'cs_4_secret_x' }),
      ),
    )

    render(<PaymentStep />)

    expect(await screen.findByTestId('express-element')).toBeInTheDocument()
    expect(screen.queryByText('Promo Code')).not.toBeInTheDocument()
    expect(
      screen.queryByPlaceholderText('Enter promo code'),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Add a promo code' }))
    const input = screen.getByPlaceholderText('Enter promo code')
    fireEvent.change(input, { target: { value: 'SAVE10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))

    await waitFor(() =>
      expect(checkoutValue.applyPromotionCode).toHaveBeenCalledWith('SAVE10'),
    )
  })

  it('shows sales tax as its own row above Total when Stripe adds it', async () => {
    setup({ plan: 'pro', held: 'free' })
    checkoutValue.total.total.minorUnitsAmount = 32591
    checkoutValue.total.taxExclusive.minorUnitsAmount = 2691
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({
          id: 'cs_tax',
          clientSecret: 'cs_tax_secret_x',
          collectsSalesTax: true,
        }),
      ),
    )

    render(<PaymentStep />)

    expect(await screen.findByText('Sales tax')).toBeInTheDocument()
    expect(screen.getByTestId('billing-address-element')).toBeInTheDocument()
    expect(screen.getByText('$26.91')).toBeInTheDocument()
    expect(screen.getByText('$325.91')).toBeInTheDocument()
  })

  it('shows an applied code as a discount row above Total', async () => {
    setup({ plan: 'pro', held: 'free' })
    checkoutValue.total.total.minorUnitsAmount = 26900
    checkoutValue.discountAmounts = [
      { promotionCode: 'SAVE30', minorUnitsAmount: 3000 },
    ]
    mswServer.use(
      http.post(CREATE_URL, () =>
        HttpResponse.json({ id: 'cs_5', clientSecret: 'cs_5_secret_x' }),
      ),
    )

    render(<PaymentStep />)

    expect(await screen.findByText('Promo code SAVE30')).toBeInTheDocument()
    expect(screen.getByText('−$30.00')).toBeInTheDocument()
    expect(screen.getByText('$269.00')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Add a promo code' }),
    ).not.toBeInTheDocument()
  })
})
