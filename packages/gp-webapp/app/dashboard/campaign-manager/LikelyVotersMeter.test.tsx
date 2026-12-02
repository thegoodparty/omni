import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type { RaceTargetMetrics } from 'helpers/types'
import LikelyVotersMeter from './LikelyVotersMeter'

let mockMetrics: Partial<RaceTargetMetrics> | null = null

vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [{ id: 1, raceTargetMetrics: mockMetrics }],
}))

let mockUnresolvable = true

vi.mock('app/dashboard/shared/useDistrictResolution', () => ({
  useDistrictResolution: () => ({ isUnresolvable: mockUnresolvable }),
}))

const DANA_METRICS = {
  projectedTurnout: 3744,
  winNumber: 1873,
  voterContactGoal: 9365,
  numberOfSeats: 1,
}

const mockContacts = (total: number) =>
  api.mock('GET /v1/campaigns/mine/voter-contacts', {
    status: 200,
    data: { sent: total, recorded: 0, total },
  })

describe('LikelyVotersMeter', () => {
  afterEach(() => {
    mockUnresolvable = true
  })

  it('shows 1 likely voter for every 5 contacts, out of the win number', async () => {
    mockMetrics = DANA_METRICS
    mockContacts(2153)

    render(<LikelyVotersMeter />)

    expect(await screen.findByText('430')).toBeInTheDocument()
    expect(
      screen.getByText('/ 1,873 votes needed to win', { exact: false }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Likely voters' }),
    ).toBeInTheDocument()
  })

  it('stops at the win number', async () => {
    mockMetrics = DANA_METRICS
    mockContacts(50000)

    render(<LikelyVotersMeter />)

    expect(await screen.findByText('1,873')).toBeInTheDocument()
  })

  it('renders nothing when the race has no win number', async () => {
    mockMetrics = { ...DANA_METRICS, winNumber: 0 }
    mockContacts(2153)

    const { container } = render(<LikelyVotersMeter />)

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(container).toBeEmptyDOMElement()
  })

  it('explains the count from the help button', async () => {
    mockMetrics = DANA_METRICS
    mockContacts(2153)
    const user = userEvent.setup()

    render(<LikelyVotersMeter />)
    await user.click(
      await screen.findByRole('button', {
        name: 'How we calculate this number',
      }),
    )

    expect(
      await screen.findByRole('heading', { name: 'Votes needed to win' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('voter contacts you make.', { exact: false }),
    ).toBeInTheDocument()
  })

  it('hands focus back to the help button when the explanation closes', async () => {
    mockMetrics = DANA_METRICS
    mockContacts(2153)
    const user = userEvent.setup()

    render(<LikelyVotersMeter />)
    const help = await screen.findByRole('button', {
      name: 'How we calculate this number',
    })
    await user.click(help)
    await screen.findByRole('heading', { name: 'Votes needed to win' })
    await user.keyboard('{Escape}')

    await waitFor(() => expect(help).toHaveFocus())
  })

  it('takes its place before the count arrives, so the page below never moves', async () => {
    mockMetrics = DANA_METRICS
    api.mock(
      'GET /v1/campaigns/mine/voter-contacts',
      () =>
        new Promise(() => {
          /* never resolves */
        }),
    )

    const { container } = render(<LikelyVotersMeter />)

    expect(
      await screen.findByLabelText('Loading likely voters'),
    ).toBeInTheDocument()
    // A block placeholder inside a <p> fails hydration on the server render.
    expect(container.querySelector('p div')).toBeNull()
    expect(
      screen.getByText('/ 1,873 votes needed to win', { exact: false }),
    ).toBeInTheDocument()
  })

  it('has the registered voters step ready as soon as the help opens', async () => {
    mockMetrics = DANA_METRICS
    mockUnresolvable = false
    mockContacts(2153)
    let statsCalls = 0
    api.mock('GET /v1/contacts/stats', () => {
      statsCalls += 1
      return {
        status: 200,
        data: {
          districtId: 'd1',
          computedAt: '2026-11-30T00:00:00Z',
          totalConstituents: 12480,
          totalConstituentsWithCellPhone: 9000,
          districtPopulation: null,
          buckets: {
            age: [],
            homeowner: [],
            education: [],
            presenceOfChildren: [],
            estimatedIncomeRange: [],
          },
        },
      }
    })
    const user = userEvent.setup()

    render(<LikelyVotersMeter />)
    await screen.findByText('430')
    await waitFor(() => expect(statsCalls).toBe(1))
    await user.click(
      screen.getByRole('button', { name: 'How we calculate this number' }),
    )

    expect(screen.getByText('12,480')).toBeInTheDocument()
  })

  it('keeps the registered voters step in place while its number loads', async () => {
    mockMetrics = DANA_METRICS
    mockUnresolvable = false
    mockContacts(2153)
    api.mock(
      'GET /v1/contacts/stats',
      () =>
        new Promise(() => {
          /* never resolves */
        }),
    )
    const user = userEvent.setup()

    render(<LikelyVotersMeter />)
    await user.click(
      await screen.findByRole('button', {
        name: 'How we calculate this number',
      }),
    )

    expect(
      await screen.findByLabelText('Loading registered voters'),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
  })

  it('reads the count fresh each time Home opens, so contacts made elsewhere show', async () => {
    mockMetrics = DANA_METRICS
    mockContacts(2153)

    const first = render(<LikelyVotersMeter />)
    expect(await screen.findByText('430')).toBeInTheDocument()
    first.unmount()

    mockContacts(2253)
    render(<LikelyVotersMeter />)

    expect(await screen.findByText('450')).toBeInTheDocument()
  })
})
