import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import type { CivicPanelSummary } from '@goodparty_org/contracts'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { useServeCitizenPanelsFlag } from '@shared/experiments/serveCitizenPanelsFlag'
import { useContactsTable } from '../../crm/ContactsTableProvider'
import { CitizensPanelSection } from './CitizensPanelSection'

// The map is the bubble map's own test; here it only needs to not draw.
vi.mock('maplibre-gl', () => ({
  default: {
    Map: class {
      constructor() {
        throw new Error('Failed to initialize WebGL')
      }
    },
  },
}))
vi.mock('../../crm/ContactsTableProvider', () => ({
  useContactsTable: vi.fn(),
}))
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'eo-test-org' }),
}))
vi.mock('@shared/experiments/serveCitizenPanelsFlag', () => ({
  useServeCitizenPanelsFlag: vi.fn(),
}))

const setContext = ({
  isWinContext = false,
  flagOn = true,
}: { isWinContext?: boolean; flagOn?: boolean } = {}) => {
  vi.mocked(useContactsTable).mockReturnValue({
    isWinContext,
    isWinContextReady: true,
  } as unknown as ReturnType<typeof useContactsTable>)
  vi.mocked(useServeCitizenPanelsFlag).mockReturnValue({
    ready: true,
    enabled: flagOn,
  })
}

const summary = (
  overrides: Partial<CivicPanelSummary> = {},
): CivicPanelSummary => {
  const members = overrides.members ?? 0
  return {
    members,
    joinedBy: { text: 0, door: 0, phone: 0, hand: 0 },
    reachedRecently: 0,
    askableNow: members,
    lastOutreachAt: null,
    progress: {
      members,
      goal: 240,
      answersNeeded: 96,
      expectedAnswers: 0,
      groupsCovered: 6,
      groupsTotal: 12,
    },
    balance: null,
    composition: null,
    bubbles: [],
    ...overrides,
  }
}

beforeEach(() => {
  testQueryClient.clear()
  api.reset()
  vi.clearAllMocks()
  setContext()
})

describe('CitizensPanelSection', () => {
  it('warns that a civic panel that ran out of texts is short of its goal', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({ members: 182 }),
    })
    api.mock('GET /v1/contacts/civic-panel/managed', {
      status: 200,
      data: {
        panel: {
          id: 'mp-1',
          status: 'exhausted',
          inviteMessage: 'Hi.',
          consentVersion: 'v1',
          approvedAt: new Date('2026-10-22T18:00:00Z'),
          approvedByUserId: 1,
          goalMembers: 240,
          freeTextCap: 15000,
          freeTextsUsed: 120,
          readyAt: null,
          pausedAt: null,
          stoppedAt: null,
          createdAt: new Date('2026-10-22T18:00:00Z'),
          updatedAt: new Date('2026-10-22T18:00:00Z'),
          progress: {
            members: 182,
            goalMembers: 240,
            wavesSent: 4,
            nextWaveAt: null,
            firstSendDate: '2026-11-04',
            readyWeekOf: '2099-11-09',
          },
        },
      },
    })

    render(<CitizensPanelSection />)

    const warning = await screen.findByTestId('citizens-panel-short-of-goal')
    expect(warning).toHaveTextContent('Your civic panel is short of its goal')
    expect(warning).toHaveTextContent(
      'What you hear may not reflect all of your district.',
    )
  })

  // The members' numbers live on the civic panel page, so the section stays
  // short on a phone.
  it('links to the civic panel page and leaves its numbers there', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({ members: 1240, reachedRecently: 300, askableNow: 940 }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByRole('link', { name: 'See your civic panel' }),
    ).toHaveAttribute(
      'href',
      '/dashboard/contacts/citizens-panel?from=contacts',
    )
    expect(
      screen.getByRole('heading', { name: 'Your civic panel' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Members')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Reached in the last 30 days'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Ready to ask')).not.toBeInTheDocument()
  })

  it('maps where members live and leaves who is behind to the civic panel page', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        members: 120,
        joinedBy: { text: 0, door: 0, phone: 0, hand: 0 },
        reachedRecently: 30,
        askableNow: 90,
        composition: {
          placeKind: 'tract',
          places: [
            { key: '37021000100', name: '1', districtShare: 0.6, members: 110 },
            {
              key: '37021000200',
              name: '2',
              label: 'around Fulshear Lake Trce, to the north',
              districtShare: 0.4,
              members: 10,
            },
          ],
          groups: [],
        },
        bubbles: [
          {
            lat: 35.204,
            lng: -82.396,
            people: 9,
            share: 0.5,
            districtShare: 0.3,
          },
        ],
      }),
    })

    render(<CitizensPanelSection />)

    const places = await screen.findByTestId('civic-panel-places')
    expect(
      within(places).getByRole('heading', {
        name: 'Where your civic panel members live',
      }),
    ).toBeInTheDocument()
    // Each tract compared by share, never a count of seats.
    const rows = within(
      within(places).getByRole('list', {
        name: 'Map of where members live, compared with residents',
      }),
    ).getAllByRole('listitem')
    // Named in words, never a tract number.
    expect(rows[0]).toHaveTextContent('Around Fulshear Lake Trce, to the north')
    expect(rows[1]).toHaveTextContent('A part of your district')
    expect(within(places).queryByText(/Tract/)).toBeNull()
    expect(
      within(places).getByText(
        "Your civic panel should look like your district. Here's how each area compares.",
      ),
    ).toBeInTheDocument()
    expect(within(places).queryByText(/seats filled/)).toBeNull()
    // No group count of its own to disagree with the panel page's petals.
    expect(screen.queryByText(/ of 12 groups/)).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'See your civic panel' }),
    ).toBeInTheDocument()
  })

  it('maps stored bubbles even when no place holds a major share', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        members: 40,
        composition: null,
        bubbles: [
          {
            lat: 35.204,
            lng: -82.396,
            people: 5,
            share: 0.5,
            districtShare: 0.3,
          },
        ],
      }),
    })

    render(<CitizensPanelSection />)

    const places = await screen.findByTestId('civic-panel-places')
    expect(
      within(places).getByText(
        "Your civic panel should look like your district. Here's how each area compares.",
      ),
    ).toBeInTheDocument()
  })

  it("leads with the panel page's count, not a chart's", async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        members: 120,
        joinedBy: { text: 0, door: 0, phone: 0, hand: 0 },
        reachedRecently: 30,
        askableNow: 90,
        composition: {
          placeKind: 'tract',
          places: [
            { key: '37021000100', name: '1', districtShare: 0.2, members: 110 },
            { key: '37021000200', name: '2', districtShare: 0.8, members: 10 },
          ],
          groups: [],
        },
      }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByTestId('citizens-panel-joined'),
    ).toHaveTextContent('120 of 240 residents have joined')
    // The map compares shares, so no number there can disagree with it.
    expect(
      within(screen.getByTestId('civic-panel-places')).queryByText(
        /residents have joined/,
      ),
    ).toBeNull()
  })

  it('says the count alone once members pass the goal', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        members: 234,
        progress: { ...summary().progress, members: 234, goal: 178 },
      }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByTestId('citizens-panel-joined'),
    ).toHaveTextContent(/^234 residents have joined$/)
  })

  it('leaves the places out when the district could not be read', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({ members: 120, reachedRecently: 30, askableNow: 90 }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByTestId('citizens-panel-joined'),
    ).toHaveTextContent('120 of 240 residents have joined')
    expect(screen.queryByTestId('civic-panel-places')).toBeNull()
  })

  it('leaves the places out when no place is a major part of the district', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        members: 120,
        reachedRecently: 30,
        askableNow: 90,
        composition: {
          placeKind: 'precinct',
          places: Array.from({ length: 50 }, (_, i) => ({
            key: `p${i}`,
            name: `${i}`,
            districtShare: 0.02,
            members: 2,
          })),
          groups: [],
        },
      }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByTestId('citizens-panel-joined'),
    ).toHaveTextContent('120 of 240 residents have joined')
    expect(screen.queryByTestId('civic-panel-places')).toBeNull()
  })

  it('says nobody has joined yet', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary(),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByText('Nobody has joined your civic panel yet.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'See your civic panel' }),
    ).not.toBeInTheDocument()
  })

  it('draws no seats before anyone joins, even with the census read', async () => {
    api.mock('GET /v1/contacts/civic-panel', {
      status: 200,
      data: summary({
        composition: {
          placeKind: 'tract',
          places: [
            { key: '37021000100', name: '1', districtShare: 0.6, members: 0 },
          ],
          groups: [],
        },
      }),
    })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByText('Nobody has joined your civic panel yet.'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('civic-panel-places')).toBeNull()
  })

  it('says what to do when the numbers cannot be read', async () => {
    api.mock('GET /v1/contacts/civic-panel', { status: 500, data: {} })

    render(<CitizensPanelSection />)

    expect(
      await screen.findByText(
        "We couldn't load your civic panel. Refresh the page to try again.",
      ),
    ).toBeInTheDocument()
  })

  it('renders nothing and asks for nothing with serve-citizen-panels off', async () => {
    setContext({ flagOn: false })
    const calls = vi.fn()
    api.mock('GET /v1/contacts/civic-panel', () => {
      calls()
      return { status: 200, data: summary({ members: 1 }) }
    })

    const { container } = render(<CitizensPanelSection />)

    await waitFor(() => expect(testQueryClient.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
    expect(calls).not.toHaveBeenCalled()
  })

  it('renders nothing on Win', async () => {
    setContext({ isWinContext: true })

    const { container } = render(<CitizensPanelSection />)

    await waitFor(() => expect(testQueryClient.isFetching()).toBe(0))
    expect(container).toBeEmptyDOMElement()
  })
})
