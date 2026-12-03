import type { OutreachDetail } from '@goodparty_org/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render, testQueryClient } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { DoorKnockingSurfaceProvider } from '../doorKnockingSurface'
import CreateListFlow from './CreateListFlow'
import type { PolygonRing } from '../VoterMapCanvas'
import type { TurfDraft } from '../turfDrafts'

// The create flow mounts milestone 2's in-flow gate, whose membership read
// reaches for the organization provider this file does not stand up. Ungated
// here; the gate's own behavior is covered in CreateListFlow.test.tsx.
vi.mock('app/dashboard/outreach/v2/gate/useOutreachGate', () => ({
  useOutreachGate: () => ({
    enabled: false,
    requirement: null,
    twoStep: false,
    membership: null,
    tcrCompliance: null,
  }),
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

// mapbox-gl-draw hands back an open ring; save must close it before POSTing.
const OPEN_RING: PolygonRing = [
  [-87.66, 41.92],
  [-87.65, 41.92],
  [-87.65, 41.93],
]

// The single turf every campaign here holds. Its polygon is `OPEN_RING`,
// so a create posts the geometry these tests already assert on.
const DRAFT: TurfDraft = {
  clientId: 'draft-1',
  polygon: OPEN_RING,
  color: '#2563eb',
  name: 'Turf 1',
  assigneeId: null,
}

const baseProps = {
  filters: {},
  onFiltersChange: vi.fn(),
  precincts: [],
  onPrecinctsChange: vi.fn(),
  votedStatus: [],
  onVotedStatusChange: vi.fn(),
  precinctOptions: {
    options: [],
    truncated: false,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  },
  onStepChange: vi.fn(),
  onClose: vi.fn(),
  source: 'outreach_page' as const,
  districtBounds: null as [[number, number], [number, number]] | null,
  districtHouseholds: 1500,
  savedLists: [],
  allContactsHouseholds: 12000,
  ring: OPEN_RING,

  drawPointCount: 3,
  drawFullScreen: false,
  onDrawFullScreenChange: vi.fn(),
  mapChromeBottomPx: 16,
  onRestartDrawing: vi.fn(),
  color: '#2563eb',
  drawnStops: null,
  onStartKnocking: vi.fn(),
  isServeOrg: false,
  unpreviewableKeys: [],
  // A settled pack: recommendations are about what the who step offers, not
  // about the district figure beside it.
  districtHouseholdsPending: false,
  districtHouseholdsFailed: false,
  districtUnavailable: false,
  audienceEmpty: false,
  orgSlug: 'campaign-9',
  addressPreview: null,
  previewPending: false,
  previewFailed: false,
  previewStale: false,
  onShowAddresses: vi.fn(),
  onHideAddresses: vi.fn(),
  onRetryAddresses: vi.fn(),
  turfDrafts: [DRAFT],
  draftStats: new Map(),
  activeDraftId: null as string | null,
  onSelectDraft: vi.fn(),
  onStartNewTurf: vi.fn(),
  onRemoveDraft: vi.fn(),
  onUpdateDraft: vi.fn(),
  onPickColor: vi.fn(),
}

const savedTurf = {
  id: 5,
  outreachId: 900,
  voterFileFilterId: 21,
  name: 'Tuesday evening',
  color: '#2563eb',
  geoPoly: {
    type: 'Polygon' as const,
    coordinates: [[...OPEN_RING, OPEN_RING[0] as [number, number]]],
  },
  stopCount: 9,
  doorCount: 9,
  peopleCount: 22,
  loggedCount: 0,
  knockedDoorCount: 0,
  routeSeconds: 1860,
  priorityId: null,
  purpose: null,
  completed: false,
  archivedAt: null,
  createdAt: new Date('2026-08-20T00:00:00Z'),
  updatedAt: new Date('2026-08-20T00:00:00Z'),
}

// The flow opens on the goal cards, and the recommendations query only fires
// once a purpose maps onto an intent — "Introduce myself" is
// `introduce_myself`, mapping onto `introduce`.
const renderAtWho = (
  props: Partial<ComponentProps<typeof CreateListFlow>> = {},
  { serveMode = false }: { serveMode?: boolean } = {},
) => {
  const flow = <CreateListFlow {...baseProps} step="filters" {...props} />
  // Only the Serve case needs the provider: the context defaults to Win, and
  // the rerenders below re-render a bare flow, which a wrapper here would
  // unmount and remount (losing the flow's own state) on every step change.
  const view = render(
    serveMode ? (
      <DoorKnockingSurfaceProvider value>{flow}</DoorKnockingSurfaceProvider>
    ) : (
      flow
    ),
  )
  fireEvent.click(screen.getByRole('button', { name: /Introduce myself/ }))
  return view
}

const RECOMMENDATION = {
  variant: 'introNeverIded' as const,
  intent: 'introduce' as const,
  filter: {
    voterStatus: ['Super', 'Likely'],
    precincts: ['Cook|101', 'Cook|102'],
  },
  count: 4200,
  voteGoalShare: 0.28,
  copy: {
    title: 'Voters you have not met',
    criteriaSummary: 'Moderate to high propensity voters, never contacted',
  },
  existingFilterId: null,
}

const EXISTING_RECOMMENDATION = {
  ...RECOMMENDATION,
  variant: 'persuadeAffinity' as const,
  intent: 'persuade' as const,
  copy: {
    title: 'Persuadable independents',
    criteriaSummary: 'Moderate to high propensity independents',
  },
  existingFilterId: 501,
}

beforeEach(() => {
  testQueryClient.clear()
  api.reset()
  vi.clearAllMocks()
})

const acceptedCalls = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter(
      ([name]) => name === EVENTS.Outreach.RecommendedList.Accepted,
    )

// The far end of a voter data page "Send outreach" that picked door knocking:
// `?recommended=` carries a variant, which the flow asks for on its own
// channel and applies exactly as tapping its card would. The card already
// answered the goal question, so the flow opens on the who stage.
const renderCarried = (
  props: Partial<ComponentProps<typeof CreateListFlow>> = {},
) => render(<CreateListFlow {...baseProps} step="filters" {...props} />)

describe('CreateListFlow — a recommendation carried in on ?recommended=', () => {
  it('skips the goal cards, fetches the variant for door knocking and applies it', async () => {
    const queries: Record<string, unknown>[] = []
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => {
      queries.push(query)
      return {
        status: 200,
        data: query.variant === 'introNeverIded' ? [RECOMMENDATION] : [],
      }
    })
    const onFiltersChange = vi.fn()
    const onRecommendedPreselectApplied = vi.fn()
    renderCarried({
      onFiltersChange,
      preselectedRecommendedVariant: 'introNeverIded',
      onRecommendedPreselectApplied,
    })

    expect(
      screen.queryByRole('button', { name: /Introduce myself/ }),
    ).toBeNull()
    // The goal is the card's: this intent's own recommendations are asked
    // for alongside the carried variant.
    await waitFor(() =>
      expect(queries).toContainEqual(
        expect.objectContaining({
          channel: 'doorKnocking',
          intent: 'introduce',
        }),
      ),
    )
    await waitFor(() =>
      expect(onFiltersChange).toHaveBeenCalledWith({
        audienceSuperVoters: true,
        audienceLikelyVoters: true,
        precincts: true,
      }),
    )
    expect(queries).toContainEqual(
      expect.objectContaining({
        channel: 'doorKnocking',
        variant: 'introNeverIded',
      }),
    )
    expect(onRecommendedPreselectApplied).toHaveBeenCalledTimes(1)
    // Still on screen, and reading as the chosen audience, so the candidate
    // sees what they arrived with.
    const card = await screen.findByTestId('recommended-list-card')
    expect(card).toHaveTextContent('Voters you have not met')
    await waitFor(() => expect(card).toHaveAttribute('aria-pressed', 'true'))
  })

  // Arriving with a list is not the candidate's own work: Exit straight away
  // keeps no draft and asks nothing, and once they act it is kept.
  it('keeps no draft when the candidate leaves before acting', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
      status: 200,
      data: query.variant === 'introNeverIded' ? [RECOMMENDATION] : [],
    }))
    const drafts: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      drafts.push(body)
      return {
        status: 200,
        data: {
          id: 61,
          name: 'Door knocking',
          status: 'draft',
        } as OutreachDetail,
      }
    })
    const onClose = vi.fn()
    renderCarried({
      savesDrafts: true,
      onClose,
      preselectedRecommendedVariant: 'introNeverIded',
    })
    const card = await screen.findByTestId('recommended-list-card')
    await waitFor(() => expect(card).toHaveAttribute('aria-pressed', 'true'))

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(drafts).toHaveLength(0)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
  })

  it('still keeps nothing when the page moves the flow on before the candidate acts', async () => {
    const drafts: unknown[] = []
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
      status: 200,
      data: query.variant === 'introNeverIded' ? [RECOMMENDATION] : [],
    }))
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      drafts.push(body)
      return {
        status: 200,
        data: {
          id: 61,
          name: 'Door knocking',
          status: 'draft',
        } as OutreachDetail,
      }
    })
    const onClose = vi.fn()
    const props = {
      savesDrafts: true,
      onClose,
      preselectedRecommendedVariant: 'introNeverIded' as const,
    }
    const { rerender } = renderCarried(props)
    await screen.findByTestId('recommended-list-card')
    rerender(<CreateListFlow {...baseProps} {...props} step="points" />)

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(drafts).toHaveLength(0)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
  })

  it('keeps nothing once the page has spent the carried variant', async () => {
    const drafts: unknown[] = []
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
      status: 200,
      data: query.variant === 'introNeverIded' ? [RECOMMENDATION] : [],
    }))
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      drafts.push(body)
      return {
        status: 200,
        data: {
          id: 62,
          name: 'Door knocking',
          status: 'draft',
        } as OutreachDetail,
      }
    })
    const onClose = vi.fn()
    const props = {
      savesDrafts: true,
      onClose,
      preselectedRecommendedVariant: 'introNeverIded' as const,
    }
    const { rerender } = renderCarried(props)
    await screen.findByTestId('recommended-list-card')
    // The page drops the variant once it is applied.
    rerender(
      <CreateListFlow
        {...baseProps}
        step="filters"
        {...props}
        preselectedRecommendedVariant={undefined}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(drafts).toHaveLength(0)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
  })

  // `existingFilterId` names a saved list the picker has to hold before it
  // can be selected, and the picker's rows arrive from their own query. Apply
  // too early and the recommendation is built as a new list instead of
  // selecting the one the candidate already has.
  it('waits for the picker rows before selecting an existing list', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
      status: 200,
      data:
        query.variant === 'persuadeAffinity' ? [EXISTING_RECOMMENDATION] : [],
    }))
    const onFiltersChange = vi.fn()
    const onRecommendedPreselectApplied = vi.fn()
    const { rerender } = renderCarried({
      onFiltersChange,
      savedLists: [],
      preselectedRecommendedVariant: 'persuadeAffinity',
      onRecommendedPreselectApplied,
    })

    // The card is on screen, nothing has been applied yet.
    expect(
      await screen.findByTestId('recommended-list-card'),
    ).toHaveTextContent('Persuadable independents')
    expect(onFiltersChange).not.toHaveBeenCalled()
    expect(onRecommendedPreselectApplied).not.toHaveBeenCalled()

    rerender(
      <CreateListFlow
        {...baseProps}
        step="filters"
        onFiltersChange={onFiltersChange}
        savedLists={[
          {
            id: 501,
            name: 'Persuadable independents',
            households: 900,
            filters: { partyDemocrat: true },
          },
        ]}
        preselectedRecommendedVariant="persuadeAffinity"
        onRecommendedPreselectApplied={onRecommendedPreselectApplied}
      />,
    )

    // Selected, not rebuilt: the draft carries the saved list's own filters.
    await waitFor(() =>
      expect(onFiltersChange).toHaveBeenCalledWith({ partyDemocrat: true }),
    )
    expect(onRecommendedPreselectApplied).toHaveBeenCalledTimes(1)
  })

  // Same stale-cache race as the outreach flows: a copy fetched before the
  // list was saved must not be applied while the fresh one is in flight.
  it('waits for a fresh copy before applying a cached recommendation', async () => {
    testQueryClient.setQueryData(
      [
        'door-knocking-preselected-recommendation',
        'campaign-9',
        'persuadeAffinity',
      ],
      { ...EXISTING_RECOMMENDATION, existingFilterId: null },
    )
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => ({
      status: 200,
      data:
        query.variant === 'persuadeAffinity' ? [EXISTING_RECOMMENDATION] : [],
    }))
    const onFiltersChange = vi.fn()
    renderCarried({
      onFiltersChange,
      savedLists: [
        {
          id: 501,
          name: 'Persuadable independents',
          households: 900,
          filters: { partyDemocrat: true },
        },
      ],
      preselectedRecommendedVariant: 'persuadeAffinity',
    })

    // Selected, not rebuilt — and only ever once.
    await waitFor(() =>
      expect(onFiltersChange).toHaveBeenCalledWith({ partyDemocrat: true }),
    )
    expect(onFiltersChange).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing on the Serve surface', async () => {
    const queries: Record<string, unknown>[] = []
    api.mock('GET /v1/campaigns/mine/recommended-lists', ({ query }) => {
      queries.push(query)
      return { status: 200, data: [RECOMMENDATION] }
    })
    renderAtWho(
      { preselectedRecommendedVariant: 'introNeverIded' },
      { serveMode: true },
    )

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(queries).toHaveLength(0)
  })
})

describe('CreateListFlow — recommended lists', () => {
  // Door knocking is ONE route for both rails, and Serve's purpose cards
  // reuse the same slug strings for a non-electoral meaning, so the purpose
  // alone cannot tell a candidate from an elected official. Recommended
  // lists are Win-only — gp-api 400s an eo- org — so a Serve session must
  // not ask for recommendations it cannot have.
  it('asks for nothing on the Serve surface', async () => {
    let requested = false
    api.mock('GET /v1/campaigns/mine/recommended-lists', () => {
      requested = true
      return { status: 200, data: [RECOMMENDATION] }
    })
    renderAtWho({}, { serveMode: true })

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(requested).toBe(false)
    expect(screen.queryByTestId('recommended-list-card')).toBeNull()
  })

  it('renders the who step unchanged when there are no recommendations', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [],
    })
    renderAtWho()

    // Wait for the initial skeleton to clear before asserting the picker
    // is present — the whole step is skeletoned while the recs query is
    // in flight (matches OutreachAudienceStep's shape).
    expect(
      await screen.findByRole('combobox', { name: 'All lists' }),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('recommended-list-card')).toBeNull()
  })

  it('shows a loading state while recommendations resolve', async () => {
    api.mock(
      'GET /v1/campaigns/mine/recommended-lists',
      () => new Promise(() => undefined),
    )
    renderAtWho()

    expect(await screen.findByTestId('who-step-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('recommended-list-card')).toBeNull()
  })

  // The households-vs-voters caveat (RecommendedListCard.tsx) is gated on
  // channel === 'doorKnocking' and had never been reachable in practice
  // before this task wired a caller that passes that channel.
  it('shows the door-knocking households-vs-voters caveat', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [RECOMMENDATION],
    })
    renderAtWho()

    await screen.findByText('Voters you have not met')
    expect(
      screen.getByText('Counts individual voters, not households.'),
    ).toBeInTheDocument()
  })

  // Door knocking is the one channel whose recommendation carries a precinct
  // filter (docs/features/recommended-lists.md). Selecting it has to reach
  // the map preview, carry the pill draft it prefilled and the precincts, and
  // finally reach the created filter's POST body.
  it('carries a recommendation’s precincts through to the created filter', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [RECOMMENDATION],
    })
    api.mock('POST /v1/door-knocking/turfs', () => ({
      status: 200,
      data: { ...savedTurf, voterFileFilterId: 88 },
    }))
    const filterCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      filterCalls.push(body)
      return {
        status: 200,
        // gp-api's own diff of the recommendation against what was
        // submitted; the conversion event reports it verbatim.
        data: {
          id: 88,
          name: body.name as string,
          recommendedModified: true,
        },
      }
    })
    const onFiltersChange = vi.fn()
    const { rerender } = renderAtWho({ onFiltersChange })

    const card = await screen.findByTestId('recommended-list-card')
    fireEvent.click(card)

    // The pill draft the recommendation resolves to, bubbled up exactly like
    // picking a saved list does — the caller (the page, here the test) is
    // what actually applies it back down as `filters`. `precincts: true` is
    // a MARK and not a filter: `savedListFilterKeys` leaves the same one for
    // a picked list, and the page turns it into the "the map can't shade by
    // Precinct" disclosure. The transform drops it from every request body.
    expect(onFiltersChange).toHaveBeenCalledWith({
      audienceSuperVoters: true,
      audienceLikelyVoters: true,
      precincts: true,
    })
    const appliedFilters = onFiltersChange.mock.calls.at(-1)?.[0]

    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(
      <CreateListFlow
        {...baseProps}
        onFiltersChange={onFiltersChange}
        filters={appliedFilters}
        step="name"
      />,
    )
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tuesday evening' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    rerender(
      <CreateListFlow
        {...baseProps}
        onFiltersChange={onFiltersChange}
        filters={appliedFilters}
        step="draw"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(filterCalls).toHaveLength(1))
    expect(filterCalls[0]).toMatchObject({
      precincts: ['Cook|101', 'Cook|102'],
      recommendedVariant: 'introNeverIded',
      recommendedChannel: 'doorKnocking',
      recommendedIntent: 'introduce',
      audienceSuperVoters: true,
      audienceLikelyVoters: true,
    })

    // The experiment's numerator on this channel. Knowable no earlier than
    // the create response, which is what carries `recommendedModified`.
    expect(acceptedCalls()).toHaveLength(1)
    expect(acceptedCalls()[0]?.[1]).toEqual({
      variant: 'introNeverIded',
      channel: 'doorKnocking',
      medium: 'doorKnocking',
      intent: 'introduce',
      count: 4200,
      voteGoalShare: 0.28,
      modified: true,
      reusedExistingList: false,
    })
  })

  // `existingFilterId` is resolved server-side, so a list deleted in the CRM
  // between the recommendations query and the tap leaves an id the picker
  // has no row for — and `selectList` reads that row for the draft's own
  // filters, so trusting the id blind seeds an empty audience under a name
  // that promises a specific one. Falling through builds the recommendation.
  it('builds the list when the existing id names no picker row', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [EXISTING_RECOMMENDATION],
    })
    const onFiltersChange = vi.fn()
    // savedLists deliberately empty: id 501 resolves to nothing.
    renderAtWho({ onFiltersChange })

    fireEvent.click(await screen.findByTestId('recommended-list-card'))

    expect(onFiltersChange).toHaveBeenCalledWith({
      audienceSuperVoters: true,
      audienceLikelyVoters: true,
      precincts: true,
    })
    expect(acceptedCalls()).toHaveLength(0)
  })

  it('selects the existing list instead of creating a duplicate', async () => {
    api.mock('GET /v1/campaigns/mine/recommended-lists', {
      status: 200,
      data: [EXISTING_RECOMMENDATION],
    })
    const filterCalls: unknown[] = []
    api.mock('POST /v1/voters/voter-file/filter', ({ body }) => {
      filterCalls.push(body)
      return { status: 200, data: { id: 999 } }
    })
    let turfBody: unknown = null
    api.mock('POST /v1/door-knocking/turfs', ({ body }) => {
      turfBody = body
      return { status: 200, data: savedTurf }
    })
    const savedLists = [
      {
        id: 501,
        name: 'Persuadable independents',
        households: 4200,
        filters: { independentAffinity: true },
      },
    ]
    const { rerender } = renderAtWho({ savedLists })

    const card = await screen.findByTestId('recommended-list-card')
    fireEvent.click(card)

    fireEvent.click(screen.getByRole('button', { name: 'Continue (1,500)' }))
    rerender(
      <CreateListFlow {...baseProps} savedLists={savedLists} step="name" />,
    )
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Tuesday evening' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    rerender(
      <CreateListFlow {...baseProps} savedLists={savedLists} step="draw" />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create outreach' }))

    await waitFor(() => expect(turfBody).not.toBeNull())
    expect(filterCalls).toHaveLength(0)
    expect(turfBody).toMatchObject({ voterFileFilterId: 501 })

    // Still an accept, and it never reaches the create above, so it needs
    // its own event or reuse is invisible in the funnel.
    expect(acceptedCalls()).toHaveLength(1)
    expect(acceptedCalls()[0]?.[1]).toEqual({
      variant: 'persuadeAffinity',
      channel: 'doorKnocking',
      medium: 'doorKnocking',
      intent: 'persuade',
      count: 4200,
      voteGoalShare: 0.28,
      modified: false,
      reusedExistingList: true,
    })
  })
})
