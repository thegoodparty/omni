import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EmailSend } from '@goodparty_org/contracts'
import { api } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import { EmailStatus, emailStatusCopy } from './EmailStatus'
import { SERVE_EMAIL_SURFACE, WIN_EMAIL_SURFACE } from './emailSurface'

const credit = vi.hoisted(() => ({ cents: 0 }))

vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: true }),
}))

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [{ hasFreeTextsOffer: false }],
}))

vi.mock('app/dashboard/shared/membership/deriveMembershipState', () => ({
  usePlan: () => ({ creditCents: credit.cents }),
}))

vi.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: vi.fn(() => Promise.resolve(null)),
}))

vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({
    confirmSetup: vi.fn().mockResolvedValue({
      setupIntent: { payment_method: 'pm_new' },
    }),
  }),
  useElements: () => ({}),
}))

const send = (over: Partial<EmailSend> = {}): EmailSend => ({
  id: 11,
  status: 'pending',
  goal: 'Hello',
  layout: 'newsletter',
  theme: 'classic_blue',
  subject: 'Hello',
  headline: null,
  body: 'Hi',
  imageUrl: null,
  buttonLabel: null,
  buttonUrl: null,
  paidForBy: null,
  date: '2026-11-03T18:00:00.000Z',
  voterFileFilterId: 1,
  recipientCount: 4800,
  recipientCap: 1000,
  priceCents: 1000,
  sentCount: 0,
  pauseReason: null,
  stopping: false,
  cardDeclined: false,
  estimate: null,
  deliveryCounts: null,
  content: {
    layout: 'long_update',
    theme: 'classic_blue',
    subject: 'Hello',
    blocks: [],
  },
  ...over,
})

describe('emailStatusCopy', () => {
  it('shows progress against the frozen cap while sending', () => {
    expect(
      emailStatusCopy(
        send({ status: 'in_progress', sentCount: 400 }),
        WIN_EMAIL_SURFACE,
      )?.title,
    ).toBe('Sending 400 of 1,000.')
  })

  it('says a paused send is paused, and which kinds clear themselves', () => {
    const manual = emailStatusCopy(
      send({ status: 'in_progress', pauseReason: 'bounce_rate' }),
      WIN_EMAIL_SURFACE,
    )
    const account = emailStatusCopy(
      send({ status: 'in_progress', pauseReason: 'daily_quota' }),
      WIN_EMAIL_SURFACE,
    )
    expect(manual?.title).toBe('Paused.')
    expect(manual?.caption).toMatch(/until we clear it/)
    expect(account?.caption).toMatch(/on its own/)
  })

  it('reports a finished send and a failed one', () => {
    expect(
      emailStatusCopy(
        send({ status: 'completed', sentCount: 987, recipientCount: 987 }),
        WIN_EMAIL_SURFACE,
      )?.caption,
    ).toBe('987 emails went out.')
    expect(
      emailStatusCopy(send({ status: 'failed' }), WIN_EMAIL_SURFACE)?.caption,
    ).toBe('Your card was not charged.')
  })

  it('shows a send stopped at the payment deadline as sent, with the count', () => {
    const stopped = send({
      status: 'completed',
      sentCount: 3200,
      recipientCount: 5000,
      recipientCap: 5000,
    })
    expect(emailStatusCopy(stopped, WIN_EMAIL_SURFACE)).toEqual({
      title: 'Sent.',
      caption: 'Sent to 3,200 of 5,000 people.',
    })
    expect(emailStatusCopy(stopped, SERVE_EMAIL_SURFACE)?.caption).toBe(
      'Sent to 3,200 of 5,000 constituents.',
    )
  })

  it('does not say a failed send that sent some was not charged', () => {
    expect(
      emailStatusCopy(
        send({ status: 'failed', sentCount: 12 }),
        WIN_EMAIL_SURFACE,
      )?.caption,
    ).toBe('12 went out before it stopped.')
  })

  it('says a draft is a draft, and has no copy for an unknown status', () => {
    expect(
      emailStatusCopy(send({ status: 'draft' }), WIN_EMAIL_SURFACE)?.title,
    ).toBe('This email is still a draft.')
    expect(
      emailStatusCopy(send({ status: 'mystery' }), WIN_EMAIL_SURFACE),
    ).toBeNull()
  })
})

describe('EmailStatus', () => {
  it('opens with the success mark right after paying', async () => {
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    api.mock('POST /v1/outreach/email/preview', {
      status: 200,
      data: { html: '<p>Hi</p>' },
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} justPaid />)

    expect(await screen.findByTestId('email-success')).toHaveTextContent(
      'Your email is scheduled',
    )
  })

  it('says a send-now email is sending right after paying', async () => {
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    api.mock('POST /v1/outreach/email/preview', {
      status: 200,
      data: { html: '<p>Hi</p>' },
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} justPaid sendNow />)

    expect(await screen.findByTestId('email-success')).toHaveTextContent(
      'Your email is sending',
    )
  })

  it('shows a scheduled send and cancels it after confirming', async () => {
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    let canceled = false
    api.mock('POST /v1/outreach/email/:id/cancel', () => {
      canceled = true
      return { status: 200, data: send({ status: 'canceled' }) }
    })
    const user = userEvent.setup()
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    expect(await screen.findByText('Scheduled.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel this email' }))
    await user.click(screen.getByRole('button', { name: 'Cancel email' }))

    expect(await screen.findByText('Canceled.')).toBeInTheDocument()
    expect(canceled).toBe(true)
  })

  it('reads back the summary and the email that was confirmed', async () => {
    const content = {
      layout: 'long_update' as const,
      theme: 'classic_blue' as const,
      subject: 'Hello',
      blocks: [{ type: 'paragraph' as const, text: 'Hi there' }],
    }
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({ content }),
    })
    const previewed: unknown[] = []
    api.mock('POST /v1/outreach/email/preview', ({ body }) => {
      previewed.push(body)
      return { status: 200, data: { html: '<p>Hi there</p>' } }
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    const summary = await screen.findByTestId('email-summary')
    expect(summary).not.toHaveTextContent('Subject')
    expect(screen.getByTestId('email-preview-subject')).toHaveTextContent(
      'Subject: Hello',
    )
    expect(screen.getByTestId('email-reach')).toHaveTextContent('1,000 people')
    expect(screen.getByTestId('email-price')).toHaveTextContent('Up to $10.00')
    expect(summary).toHaveTextContent('Nov 3')
    expect(await screen.findByTitle('Email preview')).toBeInTheDocument()
    expect(previewed).toEqual([{ content }])
  })

  it('says a send with no date goes out once it is paid', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({ date: null, priceCents: null, recipientCap: null }),
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    expect(await screen.findByTestId('email-summary')).toHaveTextContent(
      "As soon as it's paid",
    )
    expect(screen.queryByTestId('email-price')).not.toBeInTheDocument()
  })

  it('keeps the When the flow showed over the time confirm stamped', async () => {
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    render(
      <EmailStatus
        surface={WIN_EMAIL_SURFACE}
        id={11}
        sendLabel="As soon as it's paid"
      />,
    )

    const summary = await screen.findByTestId('email-summary')
    expect(summary).toHaveTextContent("As soon as it's paid")
    expect(summary).not.toHaveTextContent('Nov 3')
  })

  it('offers a new card when the send is waiting on one', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({ status: 'pending_payment' }),
    })
    api.mock('POST /v1/outreach/holds/card-intent', {
      status: 200,
      data: { clientSecret: 'seti_secret_1' },
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    expect(await screen.findByText('Update your card')).toBeInTheDocument()
    expect(await screen.findByTestId('payment-element')).toBeInTheDocument()
  })

  it('sends a new card to the hold, then confirms the send', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({ status: 'pending_payment' }),
    })
    api.mock('POST /v1/outreach/holds/card-intent', {
      status: 200,
      data: { clientSecret: 'seti_secret_1' },
    })
    const cards: unknown[] = []
    api.mock('POST /v1/outreach/holds/:outreachId/card', ({ body }) => {
      cards.push(body)
      return { status: 200, data: { outcome: 'scheduled' } }
    })
    api.mock('POST /v1/outreach/email/:id/confirm', {
      status: 200,
      data: {
        outcome: 'scheduled',
        email: send({ status: 'pending' }),
      },
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    await userEvent.click(
      await screen.findByRole('button', { name: 'Pay and send' }),
    )
    expect(await screen.findByText('Scheduled.')).toBeInTheDocument()
    expect(cards).toEqual([{ paymentMethodId: 'pm_new' }])
  })

  it('takes a new card for a scheduled send whose card was declined', async () => {
    let cardSaved = false
    api.mock('GET /v1/outreach/email/:id', () => ({
      status: 200,
      data: send({ status: 'pending', cardDeclined: !cardSaved }),
    }))
    api.mock('POST /v1/outreach/holds/card-intent', {
      status: 200,
      data: { clientSecret: 'seti_secret_1' },
    })
    api.mock('POST /v1/outreach/holds/:outreachId/card', () => {
      cardSaved = true
      return { status: 200, data: { outcome: 'scheduled' } }
    })
    let confirmed = false
    api.mock('POST /v1/outreach/email/:id/confirm', () => {
      confirmed = true
      return { status: 409, data: { message: 'already confirmed' } }
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    expect(await screen.findByText('We need a card.')).toBeInTheDocument()
    expect(screen.queryByText('Scheduled.')).not.toBeInTheDocument()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Pay and send' }),
    )
    expect(await screen.findByText('Scheduled.')).toBeInTheDocument()
    expect(screen.queryByTestId('email-update-card')).not.toBeInTheDocument()
    expect(cardSaved).toBe(true)
    expect(confirmed).toBe(false)
  })

  it('reads a Serve send through the office-scoped route', async () => {
    api.mock('GET /v1/outreach/serve/email/:id', {
      status: 200,
      data: send({ status: 'completed', sentCount: 40 }),
    })
    render(<EmailStatus surface={SERVE_EMAIL_SURFACE} id={11} />)
    expect(await screen.findByText('Sent.')).toBeInTheDocument()
  })

  it('shows how the emails did once some have gone out', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({
        status: 'completed',
        sentCount: 200,
        deliveryCounts: {
          sent: 200,
          delivered: 190,
          bounced: 10,
          complained: 1,
          opened: 80,
          clicked: 12,
          optedOut: 5,
        },
      }),
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    const results = await screen.findByTestId('email-results')
    expect(results).toHaveTextContent('Based on 200 emails sent')
    expect(results).toHaveTextContent('Delivered19095%')
    expect(results).toHaveTextContent('Opened (approximate)8040%')
    expect(results).toHaveTextContent('Clicked126% CTR')
    expect(results).toHaveTextContent('Not delivered105%')
    expect(results).toHaveTextContent('Opted out53%')
    expect(results).toHaveTextContent('Marked as spam11%')
  })

  it('shows no results before anything goes out', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 200,
      data: send({
        status: 'in_progress',
        deliveryCounts: {
          sent: 0,
          delivered: 0,
          bounced: 0,
          complained: 0,
          opened: 0,
          clicked: 0,
          optedOut: 0,
        },
      }),
    })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    await screen.findByTestId('email-summary')
    expect(screen.queryByTestId('email-results')).not.toBeInTheDocument()
  })

  it('shows no results for a scheduled send', async () => {
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    await screen.findByTestId('email-summary')
    expect(screen.queryByTestId('email-results')).not.toBeInTheDocument()
  })
})

describe('EmailStatus outreach credit', () => {
  const mockReserved = (creditReservedCents: number) =>
    api.mock('GET /v1/outreach/:id', {
      status: 200,
      data: { id: 11, creditReservedCents } as never,
    })

  beforeEach(() => {
    credit.cents = 0
    api.mock('GET /v1/outreach/email/:id', { status: 200, data: send() })
    api.mock('POST /v1/outreach/email/preview', {
      status: 200,
      data: { html: '<p>Hi</p>' },
    })
  })

  it('shows the credit used, what is left and a $0.00 charge when credit covers part', async () => {
    credit.cents = 4000
    mockReserved(600)
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} justPaid />)

    expect(await screen.findByText('Outreach credit used')).toBeInTheDocument()
    expect(screen.getByText('\u2212$6.00')).toBeInTheDocument()
    expect(
      screen.getByText('$40.00 outreach credit left after it sends.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Charged today')).toBeInTheDocument()
    expect(screen.getByText('$0.00')).toBeInTheDocument()
  })

  it('leaves the rows off when the send used no credit', async () => {
    mockReserved(0)
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} justPaid />)

    expect(await screen.findByTestId('email-success')).toBeInTheDocument()
    expect(screen.queryByText('Charged today')).not.toBeInTheDocument()
  })

  it('does not call it charged on the status page after the send', async () => {
    mockReserved(600)
    render(<EmailStatus surface={WIN_EMAIL_SURFACE} id={11} />)

    expect(await screen.findByText('Outreach credit used')).toBeInTheDocument()
    expect(screen.queryByText('Charged today')).not.toBeInTheDocument()
  })
})
