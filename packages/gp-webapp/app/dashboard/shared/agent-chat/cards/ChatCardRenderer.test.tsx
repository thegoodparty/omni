import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ChatCard, OutreachDetail } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { ChatCardRenderer } from './ChatCardRenderer'

// The flows themselves are the outreach page's components and have their own
// suite (proposalFlows.test.tsx). Here only what the chip hands them.
const flows = vi.hoisted(() => ({
  mode: 'serve' as 'win' | 'serve',
  open: vi.fn(),
  textAvailable: true,
  textResolved: true,
  winResolved: true,
}))
vi.mock('./proposalFlows', () => ({
  ProposalFlowsProvider: ({ children }: { children: React.ReactNode }) =>
    children,
  useProposalFlows: () => flows,
}))

afterEach(() => {
  flows.mode = 'serve'
  flows.textAvailable = true
  flows.textResolved = true
  flows.winResolved = true
})

const PROPOSAL_KEY = '3f2c1a90-1111-4222-8333-444455556666'

const MESSAGE = 'We are holding a listening session about the bridge closure.'

type Proposal = Extract<ChatCard, { kind: 'outreach_proposal' }>

const proposalCard = (overrides: Partial<Proposal> = {}): Proposal => ({
  kind: 'outreach_proposal',
  proposalKey: PROPOSAL_KEY,
  audience: 'Riverside neighbors',
  count: 412,
  channel: 'phoneBanking',
  audienceFilters: { homeownerNo: true, precincts: ['12'] },
  listName: 'Riverside renters',
  message: MESSAGE,
  why: 'These are the households closest to the detour.',
  deepLinkOnly: false,
  ...overrides,
})

const outreachRow: OutreachDetail = {
  id: 501,
  createdAt: new Date('2026-09-01T12:00:00.000Z'),
  updatedAt: new Date('2026-09-01T12:00:00.000Z'),
  campaignId: null,
  outreachType: 'phoneBanking',
  projectId: null,
  name: 'Riverside',
  status: 'completed',
  error: null,
  audienceRequest: null,
  script: MESSAGE,
  message: MESSAGE,
  date: new Date('2026-09-02T12:00:00.000Z'),
  imageUrl: null,
  voterFileFilterId: 77,
  doorKnockingRouteId: null,
  phoneListId: null,
  identityId: null,
  didState: null,
  didNpaSubset: [],
  title: null,
  textCount: 412,
  billableTextCount: null,
  campaignPlanDueDate: null,
  organizationSlug: 'eo-riverside',
  archivedAt: null,
}

const mockNotSent = () =>
  api.mock('GET /v1/outreach/by-proposal-key/:proposalKey', {
    status: 404,
    data: { message: 'Not Found' },
  })

const renderCard = (card: ChatCard, priorityId?: string) =>
  render(
    <ChatCardRenderer
      card={card}
      {...(priorityId !== undefined && { priorityId })}
    />,
  )

describe('ChatCardRenderer', () => {
  it('renders nothing for a kind it does not know', () => {
    // A thread written by a newer build must still open.
    const { container } = renderCard({
      kind: 'something_newer',
    } as unknown as ChatCard)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('OutreachProposalCard', () => {
  it('is the audience, the count, the one channel and a button, nothing more', async () => {
    mockNotSent()

    renderCard(proposalCard())

    expect(await screen.findByText('Riverside neighbors')).toBeInTheDocument()
    expect(
      screen.getByText('Phone banking · 412 constituents'),
    ).toBeInTheDocument()
    // No channel switcher, no why, no cost note, no compose: the agent says
    // why in its message and the flow owns everything after the button.
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(
      screen.queryByText('These are the households closest to the detour.'),
    ).toBeNull()
    expect(screen.queryByText(/pay|free/i)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it.each([
    ['text', 'Review the text'],
    ['phoneBanking', 'Start the calls'],
    ['social', 'Start the post'],
    ['doorKnocking', 'Start the walk'],
  ] as const)(
    'opens the %s flow in place, with the proposal and its priority',
    async (channel, cta) => {
      mockNotSent()
      const card = proposalCard({ channel })

      renderCard(card, 'priority-1')

      fireEvent.click(await screen.findByRole('button', { name: cta }))

      expect(flows.open).toHaveBeenCalledWith(card, 'priority-1', undefined)
    },
  )

  it('says a sampled proposal reaches some of its audience', async () => {
    mockNotSent()

    renderCard(
      proposalCard({ channel: 'text', count: 58_520, sampleSize: 4_000 }),
    )

    expect(await screen.findByText('Text 4,000 of 58,520')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Review the text' }),
    ).toBeInTheDocument()
  })

  // The panel and the new residents are one send, so the card shows one
  // audience and one count, never a line per part.
  it('shows a send to the panel and new residents as one audience and count', async () => {
    mockNotSent()

    renderCard(
      proposalCard({
        channel: 'text',
        audience: 'Your civic panel and residents across the district',
        count: 18_400,
        sampleSize: 84,
        civicPanelAsk: true,
      }),
    )

    expect(await screen.findByText('Text 84 of 18,400')).toBeInTheDocument()
    expect(
      screen.getAllByText('Your civic panel and residents across the district'),
    ).toHaveLength(1)
    expect(screen.queryByText(/\b42\b/)).toBeNull()
  })

  it('says who a report back goes to in the official’s words, and how many', async () => {
    mockNotSent()

    renderCard(
      proposalCard({
        channel: 'text',
        audience: 'Everyone you texted about Downtown parking on October 5',
        count: 236,
        reportBackForOutreachId: 77,
      }),
    )

    expect(
      await screen.findByText(
        'Everyone you texted about Downtown parking on October 5',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/236 constituents/)).toBeInTheDocument()
    expect(screen.queryByText(/ of 236/)).toBeNull()
  })

  it('reads a sample no smaller than its audience as the whole audience', async () => {
    mockNotSent()

    renderCard(proposalCard({ sampleSize: 500 }))

    expect(
      await screen.findByText('Phone banking · 412 constituents'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/ of 412/)).toBeNull()
  })

  it('says text is not available, and offers nothing, while SMS is off', async () => {
    mockNotSent()
    flows.textAvailable = false

    renderCard(proposalCard({ channel: 'text' }))

    expect(
      await screen.findByText('Texting is not available for your office yet'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('renders no text card on Win once the window has closed', async () => {
    mockNotSent()
    flows.mode = 'win'
    flows.textAvailable = false

    const { container } = renderCard(proposalCard({ channel: 'text' }))

    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(
      screen.queryByText('Texting is not available for your office yet'),
    ).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('reads as sent once its key resolves, and leads to that send', async () => {
    api.mock('GET /v1/outreach/by-proposal-key/:proposalKey', {
      status: 200,
      data: outreachRow,
    })

    renderCard(proposalCard())

    const link = await screen.findByRole('link', {
      name: /Riverside neighbors/,
    })
    expect(within(link).getByText(/Sent to 412 constituents/)).toBeVisible()
    expect(link).toHaveAttribute(
      'href',
      '/dashboard/constituent-outreach?outreachId=501',
    )
  })

  describe('a paid text', () => {
    // The viewer's day is Oct 22; the text is set for Oct 27.
    const textRow: OutreachDetail = {
      ...outreachRow,
      outreachType: 'text',
      createdAt: new Date('2026-10-22T15:11:00.000Z'),
      date: null,
      scheduledLocalDate: '2026-10-27',
      textCount: 5000,
    }

    const subtitleFor = async (row: OutreachDetail) => {
      api.mock('GET /v1/outreach/by-proposal-key/:proposalKey', {
        status: 200,
        data: row,
      })
      renderCard(proposalCard({ channel: 'text' }), 'priority-1')
      const link = await screen.findByRole('link', {
        name: /Riverside neighbors/,
      })
      return link.textContent
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-22T16:00:00'))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('reads as scheduled for its day while that day is ahead', async () => {
      expect(await subtitleFor({ ...textRow, status: 'pending' })).toContain(
        'Texting 5,000 constituents on Oct 27',
      )
    })

    it('reads as scheduled while handed off but before its day', async () => {
      const subtitle = await subtitleFor({ ...textRow, status: 'in_progress' })
      expect(subtitle).toContain('Texting 5,000 constituents on Oct 27')
      expect(subtitle).not.toContain('Sent')
      expect(subtitle).not.toContain('Oct 22')
    })

    it('reads as sent on its scheduled day once it has gone out', async () => {
      vi.setSystemTime(new Date('2026-10-28T09:00:00'))
      expect(
        await subtitleFor({ ...textRow, status: 'in_progress' }),
      ).toContain('Sent to 5,000 constituents · Oct 27')
    })

    it('reads as sent on its scheduled day once completed', async () => {
      expect(await subtitleFor({ ...textRow, status: 'completed' })).toContain(
        'Sent to 5,000 constituents · Oct 27',
      )
    })
  })

  it('shows one quiet line when the proposal cannot be resolved', async () => {
    api.mock('GET /v1/outreach/by-proposal-key/:proposalKey', {
      status: 500,
      data: { message: 'boom' },
    })

    renderCard(proposalCard())

    expect(await screen.findByText(/Could not load this/)).toBeInTheDocument()
  })
})

describe('OutreachProposalCard in Campaign Manager', () => {
  it('counts voters and opens the text flow', async () => {
    mockNotSent()
    flows.mode = 'win'
    const card = proposalCard({ channel: 'text' })

    renderCard(card)

    expect(await screen.findByText('SMS · 412 voters')).toBeInTheDocument()
    expect(screen.queryByText(/constituent/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start the text' }))
    expect(flows.open).toHaveBeenCalledWith(card, undefined, undefined)
  })

  it('holds the button until the text gate can run', async () => {
    mockNotSent()
    flows.mode = 'win'
    flows.textResolved = false

    renderCard(proposalCard({ channel: 'text' }))

    expect(
      await screen.findByRole('button', { name: 'Start the text' }),
    ).toBeDisabled()
  })

  it('does not hold another channel on the texting registration', async () => {
    mockNotSent()
    flows.mode = 'win'
    flows.textResolved = false

    renderCard(proposalCard({ channel: 'social' }))

    expect(
      await screen.findByRole('button', { name: 'Start the post' }),
    ).toBeEnabled()
  })

  it('opens any channel from a Win card', async () => {
    mockNotSent()
    flows.mode = 'win'

    const card = proposalCard({ channel: 'phoneBanking' })

    renderCard(card)

    expect(
      await screen.findByText('Phone banking · 412 voters'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start the calls' }))
    expect(flows.open).toHaveBeenCalledWith(card, undefined, undefined)
  })

  it('reads as sent and leads to the Voter Outreach row', async () => {
    flows.mode = 'win'
    api.mock('GET /v1/outreach/by-proposal-key/:proposalKey', {
      status: 200,
      data: { ...outreachRow, outreachType: 'p2p', campaignId: 9 },
    })

    renderCard(proposalCard({ channel: 'text' }))

    const link = await screen.findByRole('link', {
      name: /Riverside neighbors/,
    })
    expect(within(link).getByText(/Sent to 412 voters/)).toBeVisible()
    expect(link).toHaveAttribute('href', '/dashboard/outreach?outreachId=501')
  })
})
