import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { useSearchParams, type ReadonlyURLSearchParams } from 'next/navigation'
import type {
  CivicPanelSummary,
  Priority,
  PriorityResults,
  PriorityResultsGaps,
} from '@goodparty_org/contracts'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { CitizensPanelView } from './CitizensPanelView'

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
vi.mock('@shared/organization-picker', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOrganization: () => ({
    slug: 'eo-test',
    district: { l2Name: 'ASHEVILLE CITY' },
  }),
}))
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ errorSnackbar: vi.fn() }),
}))
vi.mock('@shared/hooks/useUser', () => ({
  useUser: () => [{ firstName: 'Ana' }],
}))
vi.mock(
  '../../../chief-of-staff/components/chat/ChiefOfStaffChatSurface',
  () => ({ default: () => null }),
)
vi.mock('../../../chief-of-staff/components/chat/FooterChatBar', () => ({
  default: () => null,
}))

const SUMMARY: CivicPanelSummary = {
  members: 40,
  joinedBy: { text: 40, door: 0, phone: 0, hand: 0 },
  reachedRecently: 15,
  askableNow: 25,
  lastOutreachAt: null,
  progress: {
    members: 40,
    goal: 240,
    answersNeeded: 96,
    expectedAnswers: 16,
    groupsCovered: 5,
    groupsTotal: 12,
  },
  balance: null,
  composition: {
    placeKind: 'tract',
    places: [
      {
        key: '37021000100',
        name: '0001.00',
        label: 'Oakdale',
        districtShare: 0.6,
        members: 30,
      },
      { key: '37021000200', name: '0002.00', districtShare: 0.4, members: 10 },
    ],
    groups: [
      { group: 'women', districtShare: 0.52, memberShare: 0.4 },
      { group: 'men', districtShare: 0.48, memberShare: 0.6 },
      { group: 'age18to24', districtShare: 0.1, memberShare: 0.02 },
      // 8 of 5 seats: already full.
      { group: 'age65plus', districtShare: 0.05, memberShare: 0.5 },
    ],
  },
}

const PRIORITY: Priority = {
  id: 'p1',
  electedOfficeId: 'eo1',
  title: 'Waste collection',
  description: '',
  source: 'community_issue',
  sourceCampaignPositionId: null,
  currentStep: null,
  nextAction: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

const resultsWith = (gaps: PriorityResultsGaps): PriorityResults => ({
  priorityId: 'p1',
  points: [],
  readStatus: {
    answers: 20,
    needed: 96,
    groupsHeard: 5,
    groupsTotal: 8,
    good: false,
    status: 'notYetRepresentative',
    underrepresented: [],
  },
  sends: [],
  respondents: {
    total: 20,
    byChannel: { text: 20, phoneBanking: 0, doorKnocking: 0 },
    joinedCivicPanel: 0,
  },
  themes: [],
  summarizing: false,
  places: [],
  groups: [],
  overview: {
    question: null,
    questionType: 'open_ended',
    counts: { sentTo: 100, responded: 20, optedOut: 0 },
    answers: [],
    outcome: null,
    signal: 'low',
    gaps,
  },
})

const GAPS: PriorityResultsGaps = {
  areas: ['Oakdale', 'Riverside'],
  unnamedAreas: 2,
  groups: ['people 18 to 24'],
}

const openOn = (query: string) =>
  vi
    .mocked(useSearchParams)
    .mockReturnValue(
      new URLSearchParams(query) as unknown as ReadonlyURLSearchParams,
    )

const mockPriority = (gaps: PriorityResultsGaps) => {
  api.mock('GET /v1/priorities/:id', { status: 200, data: PRIORITY })
  api.mock('GET /v1/priorities/:id/results', {
    status: 200,
    data: resultsWith(gaps),
  })
}

const rowOf = (name: string) => {
  const row = screen.getByText(name).closest('li')
  if (!row) throw new Error(`No row for ${name}`)
  return row
}

beforeEach(() => {
  testQueryClient.clear()
  vi.clearAllMocks()
})

describe('CitizensPanelView opened on a priority', () => {
  it('leads with who the priority has not heard from, each reachable while the panel is still filling', async () => {
    openOn('priority=p1')
    mockPriority(GAPS)

    render(<CitizensPanelView summary={SUMMARY} />)

    const card = await screen.findByTestId('civic-panel-focus')
    expect(
      within(card).getByRole('heading', {
        name: "Who we haven't heard from on waste collection",
      }),
    ).toBeInTheDocument()
    expect(card).toHaveTextContent(
      'Reach these groups at the door or by phone.',
    )
    expect(screen.queryByTestId('civic-panel-next')).not.toBeInTheDocument()

    const names = within(card)
      .getAllByRole('listitem')
      .map((li) => li.firstChild?.textContent ?? '')
    expect(names[0]).toContain('Oakdale')
    expect(names[1]).toBe('Riverside')
    expect(names[2]).toBe('People in some parts of your district')
    expect(names[3]).toContain('People 18 to 24')

    for (const name of ['Oakdale', 'People 18 to 24']) {
      const row = rowOf(name)
      expect(
        within(row).getByRole('button', { name: /^Knock doors/ }),
      ).toBeInTheDocument()
      expect(
        within(row).getByRole('button', { name: /^Call/ }),
      ).toBeInTheDocument()
    }
  })

  it('names a gap with no row on the civic panel and offers nothing for it', async () => {
    openOn('priority=p1')
    mockPriority(GAPS)

    render(<CitizensPanelView summary={SUMMARY} />)

    await screen.findByTestId('civic-panel-focus')
    for (const name of ['Riverside', 'People in some parts of your district']) {
      expect(within(rowOf(name)).queryByRole('button')).not.toBeInTheDocument()
    }
  })

  it('leaves out a gap whose seats are already full', async () => {
    openOn('priority=p1')
    mockPriority({ ...GAPS, groups: ['people 18 to 24', 'people 65 and over'] })

    render(<CitizensPanelView summary={SUMMARY} />)

    const card = await screen.findByTestId('civic-panel-focus')
    expect(card).toHaveTextContent('People 18 to 24')
    expect(card).not.toHaveTextContent('People 65 and over')
  })

  it('is the usual page when every gap is already full', async () => {
    openOn('priority=p1')
    mockPriority({ areas: [], unnamedAreas: 0, groups: ['people 65 and over'] })

    render(<CitizensPanelView summary={SUMMARY} />)

    expect(await screen.findByTestId('civic-panel-next')).toBeInTheDocument()
    expect(screen.queryByTestId('civic-panel-focus')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Back to constituents' }),
    ).toHaveAttribute('href', '/dashboard/contacts')
  })

  it('writes each area short, with its direction in parentheses', async () => {
    openOn('priority=p1')
    mockPriority({
      areas: ['Oakdale', 'around Fulshear Lake Trce, to the southwest'],
      areaNames: [
        { name: 'Oakdale' },
        { name: 'Fulshear Lake Trce', direction: 'southwest' },
      ],
      unnamedAreas: 0,
      groups: [],
    })

    render(<CitizensPanelView summary={SUMMARY} />)

    const card = await screen.findByTestId('civic-panel-focus')
    const names = within(card)
      .getAllByRole('listitem')
      .map((li) => li.firstChild?.textContent ?? '')
    expect(names[0]).toContain('Oakdale')
    expect(names[1]).toBe('Fulshear Lake Trce (southwest)')
    expect(card).not.toHaveTextContent('around')
  })

  it('goes back to what was heard on the priority', async () => {
    openOn('priority=p1')
    mockPriority(GAPS)

    render(<CitizensPanelView summary={SUMMARY} />)

    await screen.findByTestId('civic-panel-focus')
    expect(
      screen.getByRole('link', { name: 'Back to what we heard' }),
    ).toHaveAttribute('href', '/dashboard/priorities/p1/results')
  })

  it('is the usual page for a priority with no gaps', async () => {
    openOn('priority=p1')
    mockPriority({ areas: [], unnamedAreas: 0, groups: [] })

    render(<CitizensPanelView summary={SUMMARY} />)

    expect(await screen.findByTestId('civic-panel-next')).toBeInTheDocument()
    expect(screen.queryByTestId('civic-panel-focus')).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Back to constituents' }),
    ).toHaveAttribute('href', '/dashboard/contacts')
  })

  it('is the usual page for a priority this office does not hold', async () => {
    openOn('priority=someone-else')
    api.mock('GET /v1/priorities/:id', {
      status: 404,
      data: { message: 'Not found' },
    })
    api.mock('GET /v1/priorities/:id/results', {
      status: 404,
      data: { message: 'Not found' },
    })

    render(<CitizensPanelView summary={SUMMARY} />)

    expect(await screen.findByTestId('civic-panel-next')).toBeInTheDocument()
    expect(screen.queryByTestId('civic-panel-focus')).not.toBeInTheDocument()
  })

  it('is the usual page without a priority', () => {
    openOn('')

    render(<CitizensPanelView summary={SUMMARY} />)

    expect(screen.getByTestId('civic-panel-next')).toBeInTheDocument()
    expect(screen.queryByTestId('civic-panel-focus')).not.toBeInTheDocument()
  })
})
