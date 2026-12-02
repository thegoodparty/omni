import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { api } from 'helpers/test-utils/api-mocking'
import { render } from 'helpers/test-utils/render'
import { router } from 'helpers/test-utils/router-mocking'
import { EmailFlowPage } from './EmailFlowPage'
import { EmailStatusPage } from './EmailStatusPage'

vi.mock('app/shared/experiments/FeatureFlagGuard', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'test-org' }),
}))

const send = (status: string, layout = 'personal_letter') => ({
  id: 12,
  status,
  goal: 'Introduce myself to voters',
  layout: '',
  theme: '',
  subject: '',
  headline: null,
  body: '',
  imageUrl: null,
  buttonLabel: null,
  buttonUrl: null,
  paidForBy: null,
  date: null,
  voterFileFilterId: null,
  recipientCount: 0,
  content: {
    layout: layout as 'personal_letter',
    theme: 'classic_blue' as const,
    subject: 'Hello',
    blocks: [{ type: 'paragraph' as const, text: 'Hi there' }],
  },
  recipientCap: null,
  priceCents: null,
  sentCount: 0,
  pauseReason: null,
  stopping: false,
  cardDeclined: false,
  estimate: null,
  deliveryCounts: null,
})

const mockSend = (status: string, layout?: string) => {
  api.mock('GET /v1/outreach/email/:id', {
    status: 200,
    data: send(status, layout),
  })
  api.mock('GET /v1/outreach/email/sender', {
    status: 200,
    data: {
      localPart: 'renee.wells',
      address: 'renee.wells@outreachmail.goodparty.org',
      displayName: 'Renee Wells',
      forwardToEmail: 'renee@example.com',
      pendingForwardToEmail: null,
      warmingStep: 0,
      availableCap: 1000,
    },
  })
  api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })
}

describe('EmailFlowPage with a draft id', () => {
  beforeEach(() => {
    router.replace?.mockClear()
    router.push?.mockClear()
  })

  it('reopens a draft in the flow', async () => {
    mockSend('draft')
    render(<EmailFlowPage draftId={12} />)

    expect(
      await screen.findByText(/Choose a (voter|constituent) list/),
    ).toBeInTheDocument()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('sends a photo_letter draft to its status page', async () => {
    mockSend('draft', 'photo_letter')
    render(<EmailFlowPage draftId={12} />)

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/dashboard/outreach/email/12',
      ),
    )
  })

  it('sends an email that is not a draft to its status page', async () => {
    mockSend('pending')
    render(<EmailFlowPage draftId={12} />)

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        '/dashboard/outreach/email/12',
      ),
    )
  })
})

describe('EmailFlowPage with a send to duplicate', () => {
  beforeEach(() => {
    router.replace?.mockClear()
    router.push?.mockClear()
  })

  it('opens a sent email as a new copy in the flow', async () => {
    mockSend('completed')
    render(<EmailFlowPage duplicateId={12} />)

    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('sends a photo_letter send back to the outreach page', async () => {
    mockSend('completed', 'photo_letter')
    render(<EmailFlowPage duplicateId={12} />)

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/dashboard/outreach'),
    )
  })

  it('sends a send that fails to load back to the outreach page', async () => {
    api.mock('GET /v1/outreach/email/:id', {
      status: 404,
      data: { message: 'Not found' },
    })
    render(<EmailFlowPage duplicateId={12} />)

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/dashboard/outreach'),
    )
  })

  it('reopens the draft when both a draft and a copy are asked for', async () => {
    mockSend('draft')
    render(<EmailFlowPage draftId={12} duplicateId={12} />)

    expect(
      await screen.findByText(/Choose a (voter|constituent) list/),
    ).toBeInTheDocument()
  })
})

describe('EmailStatusPage', () => {
  beforeEach(() => router.push?.mockClear())

  it('takes a draft back into the flow', async () => {
    mockSend('draft')
    const user = userEvent.setup()
    render(<EmailStatusPage id={12} />)

    await user.click(
      await screen.findByRole('button', { name: 'Schedule email' }),
    )

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/outreach/email?draft=12',
    )
  })

  it('keeps Done for a photo_letter draft', async () => {
    mockSend('draft', 'photo_letter')
    render(<EmailStatusPage id={12} />)

    expect(await screen.findByRole('button', { name: 'Done' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Schedule email' })).toBeNull()
  })

  it('keeps Done for an email that is not a draft', async () => {
    mockSend('pending')
    render(<EmailStatusPage id={12} />)

    await screen.findByText('Scheduled.')
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Schedule email' })).toBeNull()
  })
})
