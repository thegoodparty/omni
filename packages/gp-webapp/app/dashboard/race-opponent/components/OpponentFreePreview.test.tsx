import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import type { RaceFieldResponse } from '@goodparty_org/contracts'
import OpponentFreePreview from './OpponentFreePreview'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'campaign-org' }),
}))

const { mockCampaign } = vi.hoisted(() => ({
  mockCampaign: { details: { raceId: 'race-hash-1' } as { raceId: string } },
}))
vi.mock('@shared/hooks/useCampaign', () => ({
  useCampaign: () => [mockCampaign],
}))

vi.mock('@shared/experiments/winPerCampaignPricingFlag', () => ({
  useWinPerCampaignPricingFlag: () => ({ ready: true, enabled: true }),
}))

const FIELD_ROUTE = 'GET /v1/campaigns/mine/race-opponent/field'

const THREE: RaceFieldResponse = {
  candidates: [
    { name: 'Marcus Webb', party: 'Nonpartisan', isIncumbent: true },
    { name: 'Priya Shah', party: 'Nonpartisan', isIncumbent: false },
    { name: 'Ray Delgado', party: null, isIncumbent: null },
  ],
}

const mockField = (data: RaceFieldResponse) =>
  api.mock(FIELD_ROUTE, { status: 200, data })

beforeEach(() => {
  vi.clearAllMocks()
  mockCampaign.details.raceId = 'race-hash-1'
})

describe('<OpponentFreePreview>', () => {
  it('lists who filed, each with Join Pro to read, then the locked Ways to stand out', async () => {
    mockField(THREE)
    render(<OpponentFreePreview />)

    expect(
      await screen.findByRole('heading', {
        name: '3 candidates filed for this seat',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Join Pro to read a brief on each of them.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Nonpartisan · Incumbent')).toBeInTheDocument()
    expect(screen.getByText('Nonpartisan · Challenger')).toBeInTheDocument()
    // Two buttons per row, one per screen size, and CSS shows only one: a
    // lock on a phone, the worded button from tablet width up.
    const rayButtons = screen.getAllByRole('button', {
      name: "Join Pro to read Ray Delgado's brief",
    })
    expect(rayButtons).toHaveLength(2)
    expect(rayButtons[0]).toHaveClass('md:hidden')
    expect(rayButtons[1]).toHaveTextContent('Join Pro to read')
    expect(rayButtons[1]).toHaveClass('hidden', 'md:inline-flex')

    expect(
      screen.getByRole('heading', { name: 'Ways to stand out' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Upgrade to see the moves that set you apart from your opponents.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Locked')).toBeInTheDocument()
    expect(
      screen.queryByText('No one else has filed for this seat yet'),
    ).toBeNull()
  })

  it('reads one candidate in the singular', async () => {
    mockField({ candidates: [THREE.candidates[0]!] })
    render(<OpponentFreePreview />)

    expect(
      await screen.findByRole('heading', {
        name: '1 candidate filed for this seat',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Join Pro to read a brief on them.'),
    ).toBeInTheDocument()
  })

  it('shows the empty field and one locked research card when nobody else filed', async () => {
    mockField({ candidates: [] })
    render(<OpponentFreePreview />)

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'No one else has filed for this seat yet',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Your opponents will show up here when they file.'),
    ).toBeInTheDocument()
    // The two placeholder rows are decoration, hidden from screen readers.
    const placeholders = screen.getByTestId('opponent-field-placeholders')
    expect(placeholders).toHaveAttribute('aria-hidden', 'true')
    expect(placeholders.children).toHaveLength(2)

    const card = screen.getByRole('region', {
      name: 'Research everyone running against you',
    })
    expect(within(card).getByLabelText('Locked')).toBeInTheDocument()
    expect(
      within(card).getByRole('heading', {
        name: 'Research everyone running against you',
      }),
    ).toBeInTheDocument()
    for (const label of [
      'A brief on every opponent',
      'A threat level for each',
      'Ways to stand out',
    ]) {
      expect(within(card).getByText(label)).toBeInTheDocument()
    }
    expect(
      within(card).getByRole('button', { name: 'Unlock with Pro' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('What you get with Pro')).toBeNull()
    expect(screen.queryByText('Add candidates you expect')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Upgrade' })).toBeNull()
  })

  it('says the list failed to load and reloads it on Try again', async () => {
    // ofetch retries a failed GET once on its own, so the read fails twice
    // before the page shows it.
    api.mockOrdered(FIELD_ROUTE, [
      { status: 500, data: { message: 'boom' } as never },
      { status: 500, data: { message: 'boom' } as never },
      { status: 200, data: THREE },
    ])
    render(<OpponentFreePreview />)

    expect(
      await screen.findByText("We couldn't load who filed for this seat"),
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('heading', {
        name: '3 candidates filed for this seat',
      }),
    ).toBeInTheDocument()
  })

  it.each([
    [
      "Join Pro to read Marcus Webb's brief",
      'Join Pro to read their brief',
      THREE,
    ],
    ['Upgrade', 'Join Pro to see ways to stand out', THREE],
    ['Unlock with Pro', 'Join Pro to research your race', { candidates: [] }],
  ])(
    'opens the opponent gate from %s, titled %s',
    async (button, title, data) => {
      mockField(data)
      render(<OpponentFreePreview />)

      const [trigger] = await screen.findAllByRole('button', { name: button })
      await userEvent.click(trigger!)

      const dialog = await screen.findByRole('dialog', { name: title })
      expect(
        within(dialog).getByText('Unlock opponent research with Pro'),
      ).toBeInTheDocument()
      expect(
        within(dialog).getByText(
          'A sourced brief on every opponent in your race',
        ),
      ).toBeInTheDocument()
      expect(
        within(dialog).getByText('Know who to spend against and who to ignore'),
      ).toBeInTheDocument()
    },
  )

  it('reads the field again when the campaign moves to another race', async () => {
    mockField({ candidates: [] })
    const { rerender } = render(<OpponentFreePreview />)
    await screen.findByText('No one else has filed for this seat yet')

    mockField(THREE)
    mockCampaign.details.raceId = 'race-hash-2'
    rerender(<OpponentFreePreview />)

    expect(
      await screen.findByRole('heading', {
        name: '3 candidates filed for this seat',
      }),
    ).toBeInTheDocument()
  })

  it('records the upgrade view once, with the version of the page shown', async () => {
    mockField(THREE)
    const { rerender } = render(<OpponentFreePreview />)

    await screen.findByRole('heading', {
      name: '3 candidates filed for this seat',
    })
    rerender(<OpponentFreePreview />)

    const viewed = vi
      .mocked(trackEvent)
      .mock.calls.filter(([name]) => name === EVENTS.RaceOpponent.UpgradeViewed)
    expect(viewed).toEqual([
      [EVENTS.RaceOpponent.UpgradeViewed, { previewState: 'candidates' }],
    ])
  })

  it('records the empty version of the page', async () => {
    mockField({ candidates: [] })
    render(<OpponentFreePreview />)

    await screen.findByText('No one else has filed for this seat yet')

    expect(trackEvent).toHaveBeenCalledWith(EVENTS.RaceOpponent.UpgradeViewed, {
      previewState: 'empty',
    })
  })
})
