import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { clientFetch } from 'gpApi/clientFetch'
import { ActiveProSubscriptionAlert } from './ActiveProSubscriptionAlert'

type MockCampaign = {
  id: number
  isPro?: boolean
  plan?: string
  planPricingModel?: 'subscription' | 'one_time' | null
  planEndsAt?: string | null
  details?: {
    electionDate?: string
    subscriptionId?: string
    subscriptionCancelAt?: number
  }
} | null

type MockUser = { metaData?: { customerId?: string } } | null

const { mockCampaign, mockUser, mockErrorSnackbar } = vi.hoisted(() => ({
  mockCampaign: { current: null as MockCampaign },
  mockUser: { current: null as MockUser },
  mockErrorSnackbar: vi.fn(),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign.current],
}))

vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [mockUser.current],
}))

vi.mock('gpApi/clientFetch', () => ({
  clientFetch: vi.fn(),
}))

vi.mock('helpers/analyticsHelper', () => ({
  EVENTS: {
    Settings: { Account: { ClickManageSubscription: 'manage_subscription' } },
  },
  trackEvent: vi.fn(),
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: mockErrorSnackbar }),
}))

const mockClientFetch = vi.mocked(clientFetch)

const proCampaign = (
  details: NonNullable<MockCampaign>['details'] = {},
): MockCampaign => ({
  id: 1,
  isPro: true,
  details: {
    electionDate: '2025-11-04',
    subscriptionId: 'sub_123',
    ...details,
  },
})

describe('ActiveProSubscriptionAlert', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCampaign.current = proCampaign()
    mockUser.current = null
    // The portal button navigates via window.location.href; stub it so jsdom
    // does not attempt a real navigation.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { href: '' },
    })
  })

  it('shows the billing portal button for a Pro campaign with an active subscription', () => {
    render(<ActiveProSubscriptionAlert />)

    expect(
      screen.getByText(/Pro subscription is still active/i),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Manage subscription' }),
    ).toBeInTheDocument()
  })

  it('redirects to the Stripe billing portal when clicked', async () => {
    mockClientFetch.mockResolvedValue({
      data: { redirectUrl: 'https://billing.stripe.com/p/session/xyz' },
    } as never)

    render(<ActiveProSubscriptionAlert />)
    await userEvent.click(
      screen.getByRole('button', { name: 'Manage subscription' }),
    )

    await waitFor(() => {
      expect(window.location.href).toBe(
        'https://billing.stripe.com/p/session/xyz',
      )
    })
  })

  it('re-enables the portal button and surfaces an error when the API returns no redirectUrl', async () => {
    mockClientFetch.mockResolvedValue({ data: {} } as never)

    render(<ActiveProSubscriptionAlert />)
    const btn = screen.getByRole('button', { name: 'Manage subscription' })
    await userEvent.click(btn)

    await waitFor(() => {
      expect(btn).not.toBeDisabled()
    })
    expect(mockErrorSnackbar).toHaveBeenCalled()
  })

  it('re-enables the portal button and surfaces an error when the API call rejects', async () => {
    mockClientFetch.mockRejectedValue(new Error('network error'))

    render(<ActiveProSubscriptionAlert />)
    const btn = screen.getByRole('button', { name: 'Manage subscription' })
    await userEvent.click(btn)

    await waitFor(() => {
      expect(btn).not.toBeDisabled()
    })
    expect(mockErrorSnackbar).toHaveBeenCalled()
  })

  it('renders nothing for a non-Pro campaign', () => {
    mockCampaign.current = { id: 1, isPro: false, details: {} }

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows the billing portal button for a Pro user with a customerId but no subscriptionId', () => {
    mockCampaign.current = proCampaign({ subscriptionId: undefined })
    mockUser.current = { metaData: { customerId: 'cus_123' } }

    render(<ActiveProSubscriptionAlert />)

    expect(
      screen.getByRole('button', { name: 'Manage subscription' }),
    ).toBeInTheDocument()
  })

  it('renders nothing for a Pro campaign with neither a subscriptionId nor a customerId (comped)', () => {
    mockCampaign.current = proCampaign({ subscriptionId: undefined })

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when a cancellation is already pending', () => {
    mockCampaign.current = proCampaign({ subscriptionCancelAt: 1786124166 })

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })

  // A one-time plan can still carry a cancelled subscription's `cancel_at`
  // (support cancellations before the server cleared it). This banner would
  // then claim a subscription is renewing for a campaign that has none.
  it('renders nothing for a one-time plan holding a cancelled subscription date', () => {
    mockCampaign.current = {
      id: 1,
      isPro: true,
      plan: 'pro',
      planPricingModel: 'one_time',
      planEndsAt: null,
      details: { subscriptionCancelAt: 1786124166 },
    }
    mockUser.current = { metaData: { customerId: 'cus_123' } }

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing for a one-time plan with a customer id and no subscription', () => {
    mockCampaign.current = {
      id: 1,
      isPro: true,
      plan: 'pro',
      planPricingModel: 'one_time',
      planEndsAt: null,
      details: {},
    }
    mockUser.current = { metaData: { customerId: 'cus_123' } }

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })

  // Subscription webhooks match on `details.subscriptionId`, so a pointer beside
  // a one-time plan is the one sign a subscription is still billing (the Team
  // upgrade path carries one deliberately). Hiding the portal here would strand
  // them: the post-election gate blocks every other way to reach Stripe.
  it('shows the portal for a one-time plan that still carries a subscription pointer', () => {
    mockCampaign.current = {
      id: 1,
      isPro: true,
      plan: 'team',
      planPricingModel: 'one_time',
      planEndsAt: null,
      details: { subscriptionId: 'sub_stray_live' },
    }

    render(<ActiveProSubscriptionAlert />)

    expect(
      screen.getByRole('button', { name: 'Manage subscription' }),
    ).toBeInTheDocument()
  })

  it('renders nothing while the campaign has not loaded', () => {
    mockCampaign.current = null

    const { container } = render(<ActiveProSubscriptionAlert />)

    expect(container).toBeEmptyDOMElement()
  })
})
