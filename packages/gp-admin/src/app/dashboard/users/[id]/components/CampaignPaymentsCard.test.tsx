import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { AdminCampaignPayment } from '@/shared/gpApi'
import { CampaignPaymentsCard } from './CampaignPaymentsCard'

const payment = (
  overrides: Partial<AdminCampaignPayment> = {}
): AdminCampaignPayment => ({
  id: 'pi_1',
  createdAt: '2026-11-01T17:00:00.000Z',
  description: 'TEXT',
  amountCents: 12_500,
  amountReceivedCents: 12_500,
  currency: 'usd',
  status: 'succeeded',
  payerUserId: 42,
  customerId: 'cus_1',
  livemode: true,
  ...overrides,
})

describe('CampaignPaymentsCard', () => {
  it('lists each payment with its payer and Stripe link', () => {
    render(
      <CampaignPaymentsCard
        result={{
          data: { payments: [payment()], hasMore: false },
          error: null,
        }}
      />
    )

    expect(screen.getByText('Text send')).toBeInTheDocument()
    expect(screen.getAllByText('$125.00')).toHaveLength(2)
    expect(screen.getByText('Paid')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '42' })).toHaveAttribute(
      'href',
      '/dashboard/users/42'
    )
    expect(screen.getByRole('link', { name: 'View' })).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/payments/pi_1'
    )
  })

  it('links a test-mode payment to the test dashboard', () => {
    render(
      <CampaignPaymentsCard
        result={{
          data: {
            payments: [
              payment({
                livemode: false,
                status: 'requires_capture',
                amountReceivedCents: 0,
                payerUserId: null,
                description: 'email',
              }),
            ],
            hasMore: false,
          },
          error: null,
        }}
      />
    )

    expect(screen.getByText('Held')).toBeInTheDocument()
    expect(screen.getByText('Email send hold')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View' })).toHaveAttribute(
      'href',
      'https://dashboard.stripe.com/test/payments/pi_1'
    )
  })

  it('says when there are no payments', () => {
    render(
      <CampaignPaymentsCard
        result={{ data: { payments: [], hasMore: false }, error: null }}
      />
    )

    expect(
      screen.getByText('No payments for this campaign yet.')
    ).toBeInTheDocument()
  })

  it('says when only the newest payments are shown', () => {
    render(
      <CampaignPaymentsCard
        result={{ data: { payments: [payment()], hasMore: true }, error: null }}
      />
    )

    expect(
      screen.getByText('Showing the newest 300. Search Stripe for the rest.')
    ).toBeInTheDocument()
  })

  it('shows the error when payments could not load', () => {
    render(
      <CampaignPaymentsCard
        result={{ data: null, error: "Couldn't load payments" }}
      />
    )

    expect(screen.getByText("Couldn't load payments")).toBeInTheDocument()
  })
})
